// App shell: boot, mode, navigation, storage state, identity, sync, and the views.
import { useEffect, useRef, useState } from 'preact/hooks';
import { bootMode } from './lib/env/boot.js';
import { writeOverride, readOverride, OVERRIDE_VALUES, LAN_HOSTS_KEY } from './lib/env/mode.js';
import { getStorageStatus } from './lib/db/quota.js';
import { openAppStore, META_STORE } from './lib/store/index.js';
import { loadMesh } from './lib/mesh/index.js';
import { loadOrCreateIdentity } from './lib/identity.js';
import { HubTransport } from './lib/sync/hub-transport.js';
import { PeerSync } from './lib/sync/peer-sync.js';
import { PresenceStore, presenceLabel } from './lib/sync/presence.js';
import { createBackoff, watchMode } from './lib/env/reconnect.js';
import { httpBaseFromWs } from './lib/push/subscribe.js';
import { startReminders } from './lib/reminder-runner.js';
import { TABS, findTab } from './lib/shell/tabs.js';
import { TabBar } from './components/TabBar.jsx';
import { SideDrawer } from './components/SideDrawer.jsx';
import { ModeIndicator } from './components/ModeIndicator.jsx';
import { StorageWarning } from './components/StorageWarning.jsx';
import { StorageUsage } from './components/StorageUsage.jsx';
import { BlobExchange } from './lib/album/exchange.js';
import { LocationPanel } from './components/LocationPanel.jsx';
import { validLocationShare } from './lib/location/share.js';
import { SettingsPanel } from './components/SettingsPanel.jsx';
import { Placeholder } from './components/Placeholder.jsx';
import { P2PPairing } from './components/P2PPairing.jsx';
import { ChatView } from './components/ChatView.jsx';
import { ListsView } from './components/ListsView.jsx';
import { CalendarView } from './components/CalendarView.jsx';
import { VaultView } from './components/VaultView.jsx';
import { AlbumView } from './components/AlbumView.jsx';
import { BackupPanel } from './components/BackupPanel.jsx';
import { ReminderSettings } from './components/ReminderSettings.jsx';
import { applyWeeklyResets } from './lib/lists/doc.js';

const RESET_CHECK_MS = 60 * 60 * 1000;

const HUB_ROOM_KEY = 'hubRoom';
const ROOM_LOST_NOTICE = 'The hub no longer knows this family room, so it may have restarted. Enter the room code again to rejoin.';

async function saveHubRoom(db, code) {
  await db.put(META_STORE, { code }, HUB_ROOM_KEY);
}

export function App() {
  const [active, setActive] = useState('chat');
  const [override, setOverride] = useState(readOverride());
  const [boot, setBoot] = useState(null);
  const [booting, setBooting] = useState(true);
  const [storage, setStorage] = useState(null);
  const [arrivals, setArrivals] = useState(0); // counts photos that finished arriving from a paired device
  const [locationShares, setLocationShares] = useState([]); // live location shares (ADR 0028), never stored
  const [showSettings, setShowSettings] = useState(false);
  const [session, setSession] = useState(null); // { store, identity, mesh }
  const [hub, setHub] = useState(null);
  const [hubStatus, setHubStatus] = useState(null);
  const [hubRoom, setHubRoom] = useState(null);
  const [peerCount, setPeerCount] = useState(0);
  const [hubNotice, setHubNotice] = useState('');
  const [presentPeers, setPresentPeers] = useState([]);
  const peersRef = useRef(new Set());
  const current = findTab(active);

  async function runBoot() {
    setBooting(true);
    setBoot(await bootMode());
    setBooting(false);
  }

  async function changeOverride(value) {
    writeOverride(value);
    setOverride(value);
    await runBoot();
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await runBoot();
      let status = await getStorageStatus();
      try {
        const store = await openAppStore();
        if (store.evicted) status = { ...status, warnings: [...status.warnings, 'evicted'] };
        const mesh = await loadMesh();
        const identity = await loadOrCreateIdentity({ db: store.db, mesh });
        const savedRoom = await store.db.get(META_STORE, HUB_ROOM_KEY);
        if (!cancelled) {
          // Set the room before the session, so the hub effect sees it when it first runs.
          setHubRoom(savedRoom?.code ?? null);
          const presence = new PresenceStore({ deviceId: identity.deviceId, name: identity.name });
          setSession({ store, identity, mesh, presence });
        }
      } catch (err) {
        console.warn('Local store unavailable', err);
        status = { ...status, warnings: [...status.warnings, 'store-unavailable'] };
      }
      if (!cancelled) setStorage(status);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Weekly list resets happen on this device, in its own time zone, when it is open and once an hour.
  useEffect(() => {
    if (!session) return undefined;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const check = () => applyWeeklyResets(session.store.doc, { nowMs: Date.now(), timeZone });
    check();
    const timer = setInterval(check, RESET_CHECK_MS);
    return () => clearInterval(timer);
  }, [session]);

  // Hub Mode: keep one socket to the daemon, and join the saved family room once it is online.
  useEffect(() => {
    if (!session || boot?.mode !== 'hub' || !boot.endpoint) return undefined;
    let autoJoined = false;
    const transport = new HubTransport({
      doc: session.store.doc,
      deviceId: session.identity.deviceId,
      url: boot.endpoint,
      presence: session.presence,
      // Reconnects wait 1 s, 2 s, 4 s ... up to 30 s, with jitter so a household's devices do not retry in step.
      backoff: createBackoff({ baseMs: 1000, capMs: 30_000, jitter: (d) => d * (0.75 + Math.random() * 0.5) }),
      onStatus: (s) => {
        setHubStatus(s);
        if (s.state === 'online' && !autoJoined && !transport.room && hubRoom) {
          autoJoined = true;
          transport
            .join(hubRoom)
            .then(() => setHubNotice(''))
            .catch((err) => {
              console.warn('Could not rejoin the family room', err);
              setHubNotice(`Could not rejoin the family room: ${err.message}`);
            });
        }
      },
    });
    setHub(transport);
    transport.connect();
    return () => {
      transport.disconnect();
      setHub(null);
      setHubStatus(null);
    };
    // hubRoom is read once per connection; later changes are applied by create/join below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, boot?.mode, boot?.endpoint]);

  // P2P Mode: if a hub appears on the network, switch to Hub Mode without a reload.
  useEffect(() => {
    if (boot?.mode !== 'p2p') return undefined;
    return watchMode({
      mode: 'p2p',
      detect: () => bootMode(),
      onChange: () => runBoot(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boot?.mode]);

  // Tell the family which screen this device is on, and show who else is around.
  useEffect(() => {
    session?.presence.setLocal({ view: active });
  }, [session, active]);

  useEffect(() => {
    if (!session) return undefined;
    setPresentPeers(session.presence.peers());
    return session.presence.subscribe(setPresentPeers);
  }, [session]);

  // Reminders: local timers always, and hub push when this device has allowed it.
  useEffect(() => {
    if (!session) return undefined;
    return startReminders({
      doc: session.store.doc,
      deviceId: session.identity.deviceId,
      mode: boot?.mode === 'hub' ? 'hub' : 'p2p',
      endpoint: boot?.endpoint ?? null,
    });
  }, [session, boot?.mode, boot?.endpoint]);

  async function createRoom() {
    const code = await hub.create();
    await saveHubRoom(session.store.db, code);
    setHubRoom(code);
    return code;
  }

  async function joinRoom(code) {
    if (!/^\d{6}$/.test(code)) throw new Error('A family room code is 6 digits.');
    await hub.join(code);
    await saveHubRoom(session.store.db, code);
    setHubRoom(code);
    setHubNotice('');
  }

  // One photo exchange per session, so a partial photo resumes after a reconnect (ADR 0022).
  // It sends through whichever paired device is open.
  const exchangeRef = useRef(null);
  const vaultWantedRef = useRef([]); // document blob ids, set by the vault while it is unlocked
  if (session && exchangeRef.current?.doc !== session.store.doc) {
    exchangeRef.current?.close();
    exchangeRef.current = new BlobExchange({
      db: session.store.db,
      doc: session.store.doc,
      send: (envelope) => [...peersRef.current].find((p) => p.open)?.sendTransfer(envelope) ?? false,
      onStored: () => setArrivals((n) => n + 1),
      extraBlobIds: () => vaultWantedRef.current,
    });
  }
  const onVaultWantedIds = (ids) => {
    vaultWantedRef.current = ids;
    exchangeRef.current?.requestMissing();
  };

  const onChannel = (channel) => {
    const exchange = exchangeRef.current;
    const sync = new PeerSync({
      doc: session.store.doc,
      channel,
      presence: session.presence,
      onChange: () => setPeerCount([...peersRef.current].filter((p) => p.open).length),
      onTransfer: (envelope) => {
        // Location shares are not photos. Check them, and keep them in memory only.
        if (envelope?.type === 'location') {
          const share = validLocationShare(envelope, Date.now());
          if (share) setLocationShares((prev) => [...prev, share].slice(-50));
          return;
        }
        exchange.onMessage(envelope);
      },
      onOpen: () => exchange.resume(),
    });
    peersRef.current.add(sync);
    setPeerCount([...peersRef.current].filter((p) => p.open).length);
  };

  // The album keeps photos on the hub only when this device is in a family room on the hub.
  const albumHub = boot?.mode === 'hub' && boot.endpoint && hubRoom ? { base: httpBaseFromWs(boot.endpoint), room: hubRoom } : null;

  return (
    <div class="app">
      <a class="skip-link" href="#main">Skip to main content</a>
      <header class="topbar">
        <h1 class="brand">tpt-family-hub</h1>
        {boot ? (
          <ModeIndicator mode={boot.mode} source={boot.source} endpoint={boot.endpoint} />
        ) : (
          <span class="badge detecting" role="status">Detecting…</span>
        )}
        <button class="ghost" type="button" aria-expanded={showSettings} aria-controls="settings-panel" onClick={() => setShowSettings(!showSettings)}>
          Settings
        </button>
      </header>

      <StorageWarning status={storage} />

      {session && (
        <LocationPanel
          doc={session.store.doc}
          identity={session.identity}
          mode={boot?.mode === 'hub' ? 'hub' : 'p2p'}
          peerCount={peerCount}
          shares={locationShares}
          onShared={(share) => setLocationShares((prev) => [...prev, share].slice(-50))}
          sendToPeers={(msg) => [...peersRef.current].filter((p) => p.open).reduce((n, p) => n + (p.sendTransfer(msg) ? 1 : 0), 0)}
        />
      )}

      {showSettings && (
        <div id="settings-panel">
          <SettingsPanel
            override={override}
            overrideValues={OVERRIDE_VALUES}
            lanHostsKey={LAN_HOSTS_KEY}
            onOverride={changeOverride}
            onSaved={runBoot}
          />
          {session && (
            <>
              <ReminderSettings mode={boot?.mode === 'hub' ? 'hub' : 'p2p'} endpoint={boot?.endpoint ?? null} deviceId={session.identity.deviceId} />
              <BackupPanel doc={session.store.doc} db={session.store.db} />
              <StorageUsage db={session.store.db} />
            </>
          )}
        </div>
      )}

      {presentPeers.length > 0 && (
        <p class="meta presence" aria-live="polite">
          {presentPeers.map((p) => presenceLabel(p)).join(' · ')}
        </p>
      )}

      <div class="layout">
        <SideDrawer tabs={TABS} active={active} onSelect={setActive} />
        <main id="main" class="view">
          {booting ? (
            <p class="muted">Checking for your family hub…</p>
          ) : (
            <>
              {boot?.mode === 'p2p' && session && <P2PPairing onChannel={onChannel} />}
              {current.id === 'chat' ? (
                session ? (
                  <ChatView
                    doc={session.store.doc}
                    identity={session.identity}
                    mesh={session.mesh}
                    mode={boot?.mode === 'hub' ? 'hub' : 'p2p'}
                    hubRoom={hubRoom}
                    hubStatus={hubStatus}
                    hubNotice={hubStatus?.roomLost ? ROOM_LOST_NOTICE : hubNotice}
                    peerCount={peerCount}
                    onCreateRoom={createRoom}
                    onJoinRoom={joinRoom}
                  />
                ) : (
                  <p class="muted">Opening your local store…</p>
                )
              ) : current.id === 'lists' && session ? (
                <ListsView doc={session.store.doc} identity={session.identity} presence={session.presence} />
              ) : current.id === 'calendar' && session ? (
                <CalendarView doc={session.store.doc} identity={session.identity} />
              ) : current.id === 'album' && session ? (
                <AlbumView
                  doc={session.store.doc}
                  identity={session.identity}
                  db={session.store.db}
                  mode={boot?.mode === 'hub' ? 'hub' : 'p2p'}
                  hub={albumHub}
                  arrivals={arrivals}
                />
              ) : current.id === 'vault' && session ? (
                <VaultView
                  doc={session.store.doc}
                  identity={session.identity}
                  mesh={session.mesh}
                  db={session.store.db}
                  hub={albumHub}
                  arrivals={arrivals}
                  onWantedIds={onVaultWantedIds}
                />
              ) : (
                <Placeholder tab={current} mode={boot?.mode ?? 'p2p'} />
              )}
            </>
          )}
        </main>
      </div>

      <TabBar tabs={TABS} active={active} onSelect={setActive} />
    </div>
  );
}

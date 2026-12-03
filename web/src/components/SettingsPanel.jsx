// Settings: manual mode override (for testing) and the LAN host list used for Hub detection.
import { useState } from 'preact/hooks';
import { LAN_HOSTS_KEY } from '../lib/env/mode.js';

const labels = { auto: 'Automatic (detect the hub)', hub: 'Force Hub Mode', p2p: 'Force P2P Mode' };

export function SettingsPanel({ override, overrideValues, onOverride, onSaved }) {
  const [lanHosts, setLanHosts] = useState(globalThis.localStorage?.getItem(LAN_HOSTS_KEY) ?? '');

  function saveHosts(event) {
    event.preventDefault();
    if (lanHosts.trim()) {
      globalThis.localStorage?.setItem(LAN_HOSTS_KEY, lanHosts.trim());
    } else {
      globalThis.localStorage?.removeItem(LAN_HOSTS_KEY);
    }
    onSaved();
  }

  return (
    <section class="settings" aria-labelledby="settings-title">
      <h2 id="settings-title">Settings</h2>
      <fieldset>
        <legend>Mode</legend>
        {overrideValues.map((value) => (
          <label class="radio" key={value}>
            <input
              type="radio"
              name="mode"
              value={value}
              checked={override === value}
              onChange={() => onOverride(value)}
            />
            {labels[value]}
          </label>
        ))}
      </fieldset>
      <form onSubmit={saveHosts}>
        <label for="lan-hosts">LAN hub addresses (comma-separated)</label>
        <input
          id="lan-hosts"
          type="text"
          value={lanHosts}
          onInput={(e) => setLanHosts(e.currentTarget.value)}
          placeholder="homeassistant.local"
          autocomplete="off"
        />
        <button type="submit">Save and re-check</button>
      </form>
    </section>
  );
}

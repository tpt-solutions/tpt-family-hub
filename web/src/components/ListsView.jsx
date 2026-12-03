// Lists tab: shopping lists grouped by category, chore lists with history, and quick notes.
// Lists live in the shared Yjs document, so they sync with the rest of the family's data.
import { useEffect, useState } from 'preact/hooks';
import { newMessageId } from '../lib/chat/model.js';
import {
  createList,
  createFromTemplate,
  addItem,
  setDone,
  moveItem,
  deleteItem,
  renameItem,
  setAssignee,
  resetList,
  listsSnapshot,
  choreHistory,
  rulesText,
  setRulesText,
} from '../lib/lists/doc.js';
import { TEMPLATES, LIST_KINDS, OTHER_CATEGORY } from '../lib/lists/model.js';

const KIND_LABELS = { shopping: 'Shopping', chores: 'Chores', notes: 'Notes' };

function groupByCategory(items) {
  const groups = new Map();
  for (const item of items) {
    const key = item.category ?? OTHER_CATEGORY;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.entries()].sort(([a], [b]) => (a === OTHER_CATEGORY ? 1 : b === OTHER_CATEGORY ? -1 : a.localeCompare(b)));
}

/**
 * @param {{ doc: import('yjs').Doc, identity: { deviceId: string, name: string } }} props
 */
export function ListsView({ doc, identity, presence = null }) {
  const [, setTick] = useState(0);
  // Presence: while a checkbox has focus, the family sees which item this device is checking.
  const onActive = (text) => presence?.setLocal({ itemText: text });
  useEffect(() => () => presence?.setLocal({ itemText: null }), [presence]);
  const [selected, setSelected] = useState(null);
  const [itemText, setItemText] = useState('');
  const [assignee, setAssigneeText] = useState('');
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rulesDraft, setRulesDraft] = useState('');

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    doc.on('update', bump);
    return () => doc.off('update', bump);
  }, [doc]);

  const lists = listsSnapshot(doc);
  const list = lists.find((l) => l.id === selected) ?? lists[0] ?? null;
  const me = identity.name || 'Family member';

  function run(fn) {
    setError('');
    try {
      fn();
    } catch (err) {
      setError(err.message);
    }
  }

  function addFromForm(e) {
    e.preventDefault();
    if (!list) return;
    run(() => {
      addItem(doc, list.id, { id: newMessageId(), text: itemText, assignee: list.kind === 'chores' ? assignee.trim() || null : null });
      setItemText('');
    });
  }

  function startList(kind, name) {
    run(() => {
      const id = newMessageId();
      createList(doc, { id, name, kind });
      setSelected(id);
    });
  }

  function startTemplate(key) {
    run(() => setSelected(createFromTemplate(doc, key)));
  }

  const templatesToOffer = Object.entries(TEMPLATES).filter(([key]) => !lists.some((l) => l.id === `tpl_${key}`));

  return (
    <section class="lists" aria-label="Lists">
      <aside class="lists-sidebar">
        <h2>Lists</h2>
        <ul class="convo-list">
          {lists.map((l) => (
            <li key={l.id}>
              <button type="button" class={list?.id === l.id ? 'selected' : ''} onClick={() => setSelected(l.id)}>
                {l.name}
                <span class="meta"> {KIND_LABELS[l.kind] ?? l.kind}</span>
              </button>
            </li>
          ))}
        </ul>

        <form
          class="new-list"
          onSubmit={(e) => {
            e.preventDefault();
            const name = newName.trim();
            if (!name) return setError('Give the list a name.');
            startList('shopping', name);
            setNewName('');
          }}
        >
          <label for="new-list-name">New list</label>
          <input id="new-list-name" value={newName} onInput={(e) => setNewName(e.currentTarget.value)} placeholder="Name" maxLength={60} />
          <div class="row">
            {LIST_KINDS.map((kind) => (
              <button key={kind} type="button" onClick={() => startList(kind, newName.trim() || KIND_LABELS[kind])}>
                {KIND_LABELS[kind]}
              </button>
            ))}
          </div>
        </form>

        {templatesToOffer.map(([key, t]) => (
          <button key={key} type="button" class="template" onClick={() => startTemplate(key)}>
            Add "{t.name}"
          </button>
        ))}

        <details class="rules" open={rulesOpen} onToggle={(e) => setRulesOpen(e.currentTarget.open)}>
          <summary onClick={() => setRulesDraft(rulesText(doc))}>Categories</summary>
          <p class="meta">One category per line: "Dairy: milk, cheese". The first matching line wins.</p>
          <textarea rows={8} aria-label="Category rules" value={rulesDraft} onInput={(e) => setRulesDraft(e.currentTarget.value)} />
          <button type="button" onClick={() => run(() => setRulesText(doc, rulesDraft))}>Save categories</button>
        </details>
      </aside>

      <div class="lists-main">
        {!list ? (
          <p class="muted">Start a list on the left, or add the Weekly Groceries template.</p>
        ) : (
          <>
            <header class="chat-head">
              <h2>{list.name}</h2>
              <span class="meta">
                {KIND_LABELS[list.kind]}
                {list.resetWeekly ? ' · resets every Sunday' : ''}
              </span>
              <button type="button" class="ghost" onClick={() => run(() => resetList(doc, list.id))}>
                Untick all
              </button>
            </header>

            {error && <p class="error" role="alert">{error}</p>}

            {list.kind === 'shopping' &&
              groupByCategory(list.items).map(([category, items]) => (
                <fieldset class="category" key={category}>
                  <legend>{category}</legend>
                  <ul class="list-items">
                    {items.map((item) => (
                      <ListRow key={item.id} item={item} list={list} run={run} doc={doc} by={me} onActive={onActive} />
                    ))}
                  </ul>
                </fieldset>
              ))}

            {list.kind !== 'shopping' && (
              <ul class="list-items">
                {list.items.length === 0 && <li class="muted">Nothing here yet.</li>}
                {list.items.map((item) => (
                  <ListRow key={item.id} item={item} list={list} run={run} doc={doc} by={me} onActive={onActive} />
                ))}
              </ul>
            )}

            <form class="composer" onSubmit={addFromForm}>
              <label class="sr-only" for="list-item">Add an item</label>
              <input id="list-item" value={itemText} onInput={(e) => setItemText(e.currentTarget.value)} maxLength={200} placeholder={list.kind === 'notes' ? 'Write a note' : 'Add an item'} />
              {list.kind === 'chores' && (
                <>
                  <label class="sr-only" for="list-assignee">Assigned to</label>
                  <input id="list-assignee" value={assignee} onInput={(e) => setAssigneeText(e.currentTarget.value)} placeholder="Who" maxLength={40} />
                </>
              )}
              <button type="submit" class="primary" disabled={!itemText.trim()}>Add</button>
            </form>

            {list.kind === 'chores' && (
              <section class="history" aria-label="Chore history">
                <h3>History</h3>
                <ul>
                  {choreHistory(doc, list.id).slice(0, 50).map((h) => (
                    <li key={h.id}>
                      {h.text} done by {h.by ?? 'someone'} on {new Date(h.ts).toLocaleDateString()}
                    </li>
                  ))}
                  {choreHistory(doc, list.id).length === 0 && <li class="muted">No chores done yet.</li>}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function ListRow({ item, list, run, doc, by, onActive = () => {} }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.text);
  const [assigning, setAssigning] = useState(false);
  const [assignDraft, setAssignDraft] = useState(item.assignee ?? '');
  const canTick = list.kind !== 'notes';
  return (
    <li class={`list-item${item.done ? ' done' : ''}`}>
      {canTick && (
        <input
          type="checkbox"
          id={`item-${item.id}`}
          checked={item.done}
          onFocus={() => onActive(item.text)}
          onBlur={() => onActive(null)}
          onChange={(e) => run(() => setDone(doc, list.id, item.id, e.currentTarget.checked, { by }))}
        />
      )}
      {editing ? (
        <form
          class="inline-edit"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => renameItem(doc, list.id, item.id, draft));
            setEditing(false);
          }}
        >
          <label class="sr-only" for={`edit-${item.id}`}>Item text</label>
          <input id={`edit-${item.id}`} value={draft} onInput={(e) => setDraft(e.currentTarget.value)} maxLength={200} />
          <button type="submit">Save</button>
        </form>
      ) : (
        <label for={canTick ? `item-${item.id}` : undefined} class="item-text">
          {item.text}
          {showCategory && item.category && <span class="meta"> {item.category}</span>}
          {item.assignee && <span class="meta"> · {item.assignee}</span>}
        </label>
      )}
      {assigning && (
        <form
          class="inline-edit"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => setAssignee(doc, list.id, item.id, assignDraft.trim()));
            setAssigning(false);
          }}
        >
          <label class="sr-only" for={`assign-${item.id}`}>Assign to</label>
          <input id={`assign-${item.id}`} value={assignDraft} onInput={(e) => setAssignDraft(e.currentTarget.value)} maxLength={40} placeholder="Who" />
          <button type="submit">Save</button>
        </form>
      )}
      <span class="item-actions">
        {list.kind === 'chores' && !assigning && (
          <button type="button" class="ghost" onClick={() => setAssigning(true)}>
            Assign
          </button>
        )}
        {!editing && (
          <button type="button" class="ghost" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        <button type="button" class="ghost" aria-label={`Move ${item.text} up`} onClick={() => run(() => moveItem(doc, list.id, item.id, -1))}>
          ↑
        </button>
        <button type="button" class="ghost" aria-label={`Move ${item.text} down`} onClick={() => run(() => moveItem(doc, list.id, item.id, 1))}>
          ↓
        </button>
        <button type="button" class="ghost" aria-label={`Delete ${item.text}`} onClick={() => run(() => deleteItem(doc, list.id, item.id))}>
          Delete
        </button>
      </span>
    </li>
  );
}

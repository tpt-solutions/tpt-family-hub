// Calendar tab: agenda, week and day views, an event form, and a panel for conflicting edits.
import { useEffect, useState } from 'preact/hooks';
import { DAY_MS, colourFor, dayKey, startOfDay, occurrencesBetween, localInstant, RECURRENCE } from '../lib/calendar/model.js';
import { createEvent, editEvent, deleteEvent, resolveConflict, eventsSnapshot } from '../lib/calendar/doc.js';

const VIEWS = { agenda: 14, week: 7, day: 1 };
const LABELS = { none: 'Does not repeat', daily: 'Every day', weekly: 'Every week' };

function timeOf(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function dayLabel(ms) {
  return new Date(ms).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

function blankForm(day) {
  return { title: '', date: dayKey(day), startTime: '09:00', endTime: '10:00', assignees: '', location: '', recurrence: 'none', locationAsk: false };
}

function formFromEvent(e) {
  return {
    title: e.title,
    date: dayKey(e.start),
    startTime: hhmm(e.start),
    endTime: hhmm(e.end),
    assignees: e.assignees.join(', '),
    location: e.location ?? '',
    recurrence: e.recurrence,
    locationAsk: e.locationAsk === true,
  };
}

function hhmm(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * @param {{ doc: import('yjs').Doc, identity: { name: string } }} props
 */
export function CalendarView({ doc, identity }) {
  const [, setTick] = useState(0);
  const [view, setView] = useState('week');
  const [anchor, setAnchor] = useState(() => startOfDay(Date.now()));
  const [form, setForm] = useState(null); // { editingId: string|null, ...fields }
  const [error, setError] = useState('');
  const me = identity.name || 'Family member';

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    doc.on('update', bump);
    return () => doc.off('update', bump);
  }, [doc]);

  const days = VIEWS[view];
  const from = anchor;
  const to = anchor + days * DAY_MS;
  const events = eventsSnapshot(doc);

  // Each day in range, with the occurrences that start on it.
  const occurrences = events.flatMap((e) =>
    occurrencesBetween(e, from, to).map((o) => ({ event: e, start: o.start, end: o.end })),
  );
  const dayList = Array.from({ length: days }, (_, i) => anchor + i * DAY_MS);
  const byDay = new Map(dayList.map((d) => [dayKey(d), []]));
  for (const o of occurrences) byDay.get(dayKey(o.start))?.push(o);
  for (const list of byDay.values()) list.sort((a, b) => a.start - b.start);

  function run(fn) {
    setError('');
    try {
      fn();
    } catch (err) {
      setError(err.message);
    }
  }

  function save(e) {
    e.preventDefault();
    run(() => {
      const start = localInstant(form.date, form.startTime);
      const end = localInstant(form.date, form.endTime);
      if (start === null || end === null) throw new Error('Choose a date and times.');
      const fields = {
        title: form.title,
        start,
        end,
        assignees: form.assignees.split(',').map((a) => a.trim()).filter(Boolean),
        location: form.location,
        recurrence: form.recurrence,
        locationAsk: form.locationAsk === true,
      };
      if (form.editingId) editEvent(doc, form.editingId, fields, { by: me });
      else createEvent(doc, { ...fields, by: me });
      setForm(null);
    });
  }

  function shift(direction) {
    setAnchor(anchor + direction * days * DAY_MS);
  }

  const conflicted = events.filter((e) => e.conflicts.length > 1);

  return (
    <section class="calendar" aria-label="Calendar">
      <header class="chat-head">
        <h2>Calendar</h2>
        <div class="row" role="group" aria-label="View">
          {Object.keys(VIEWS).map((v) => (
            <button key={v} type="button" class={view === v ? 'selected' : ''} onClick={() => setView(v)}>
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>
        <div class="row">
          <button type="button" onClick={() => shift(-1)} aria-label="Previous">‹</button>
          <button type="button" onClick={() => setAnchor(startOfDay(Date.now()))}>Today</button>
          <button type="button" onClick={() => shift(1)} aria-label="Next">›</button>
        </div>
        <button type="button" class="primary" onClick={() => setForm({ editingId: null, ...blankForm(anchor) })}>
          New event
        </button>
      </header>

      {error && <p class="error" role="alert">{error}</p>}

      {conflicted.length > 0 && (
        <section class="conflicts" aria-label="Conflicting edits">
          <h3>Two versions of an event</h3>
          <p class="meta">Two family members changed the same event while apart. Choose the version to keep.</p>
          {conflicted.map((e) => (
            <div key={e.id} class="conflict">
              <strong>{e.title}</strong>
              <ul>
                {e.conflicts.map((c) => (
                  <li key={c.revId}>
                    "{c.title}" at {timeOf(c.start)}, edited by {c.by}{' '}
                    <button type="button" onClick={() => run(() => resolveConflict(doc, e.id, c.revId, { by: me }))}>
                      Keep this one
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {form && (
        <form class="event-form" onSubmit={save} aria-label={form.editingId ? 'Edit event' : 'New event'}>
          <label for="ev-title">Title</label>
          <input id="ev-title" required maxLength={200} value={form.title} onInput={(e) => setForm({ ...form, title: e.currentTarget.value })} />
          <label for="ev-date">Date</label>
          <input id="ev-date" type="date" required value={form.date} onInput={(e) => setForm({ ...form, date: e.currentTarget.value })} />
          <label for="ev-start">Starts</label>
          <input id="ev-start" type="time" required value={form.startTime} onInput={(e) => setForm({ ...form, startTime: e.currentTarget.value })} />
          <label for="ev-end">Ends</label>
          <input id="ev-end" type="time" required value={form.endTime} onInput={(e) => setForm({ ...form, endTime: e.currentTarget.value })} />
          <label for="ev-who">Who (comma separated)</label>
          <input id="ev-who" value={form.assignees} onInput={(e) => setForm({ ...form, assignees: e.currentTarget.value })} />
          <label for="ev-where">Location (optional)</label>
          <input id="ev-where" value={form.location} onInput={(e) => setForm({ ...form, location: e.currentTarget.value })} />
          <label class="row">
            <input type="checkbox" checked={form.locationAsk} onChange={(e) => setForm({ ...form, locationAsk: e.currentTarget.checked })} />
            Ask the family to share their location at the start (each device asks first; shared only between paired devices)
          </label>
          <label for="ev-repeat">Repeats</label>
          <select id="ev-repeat" value={form.recurrence} onChange={(e) => setForm({ ...form, recurrence: e.currentTarget.value })}>
            {RECURRENCE.map((r) => (
              <option key={r} value={r}>{LABELS[r]}</option>
            ))}
          </select>
          <div class="row">
            <button type="submit" class="primary">{form.editingId ? 'Save event' : 'Add event'}</button>
            <button type="button" class="ghost" onClick={() => setForm(null)}>Cancel</button>
            {form.editingId && (
              <button type="button" class="ghost" onClick={() => run(() => { deleteEvent(doc, form.editingId); setForm(null); })}>
                Delete event
              </button>
            )}
          </div>
        </form>
      )}

      <div class={`calendar-days view-${view}`}>
        {dayList.map((day) => {
          const key = dayKey(day);
          const list = byDay.get(key) ?? [];
          return (
            <section class="cal-day" key={key} aria-label={dayLabel(day)}>
              <h3>{dayLabel(day)}</h3>
              {list.length === 0 && <p class="muted">Nothing planned.</p>}
              <ul class="cal-events">
                {list.map((o) => {
                  const who = o.event.assignees[0] ?? 'family';
                  return (
                    <li key={`${o.event.id}-${o.start}`}>
                      <button
                        type="button"
                        class="cal-event"
                        style={{ background: colourFor(who) }}
                        onClick={() => setForm({ editingId: o.event.id, ...formFromEvent(o.event) })}
                      >
                        <span class="cal-time">{timeOf(o.start)}–{timeOf(o.end)}</span> {o.event.title}
                        {o.event.assignees.length > 0 && <span class="cal-who"> · {o.event.assignees.join(', ')}</span>}
                        {o.event.location && <span class="cal-where"> · {o.event.location}</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </section>
  );
}

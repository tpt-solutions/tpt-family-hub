// Side drawer: the navigation on wide screens, where a bottom bar looks out of place.

export function SideDrawer({ tabs, active, onSelect }) {
  return (
    <aside class="drawer" aria-label="Apps">
      <ul>
        {tabs.map((tab) => (
          <li key={tab.id}>
            <button
              type="button"
              class={tab.id === active ? 'selected' : ''}
              aria-current={tab.id === active ? 'page' : undefined}
              onClick={() => onSelect(tab.id)}
            >
              <span aria-hidden="true">{tab.glyph}</span> {tab.label}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}

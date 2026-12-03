// Bottom tab bar for narrow screens. Hidden at and above the drawer breakpoint (see styles.css).

export function TabBar({ tabs, active, onSelect }) {
  return (
    <nav class="tabbar" aria-label="Apps">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          class={tab.id === active ? 'selected' : ''}
          aria-current={tab.id === active ? 'page' : undefined}
          onClick={() => onSelect(tab.id)}
        >
          <span class="glyph" aria-hidden="true">{tab.glyph}</span>
          <span class="label">{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}

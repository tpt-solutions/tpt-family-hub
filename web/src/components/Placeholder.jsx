// Stand-in view for each app until its phase lands. Shows the active mode so the boot path is visible.

export function Placeholder({ tab, mode }) {
  if (!tab) return null;
  return (
    <section>
      <h2>{tab.label}</h2>
      <p class="muted">
        Arrives in Phase {tab.phase}. Mode: {mode === 'hub' ? 'Hub' : 'P2P'}.
      </p>
    </section>
  );
}

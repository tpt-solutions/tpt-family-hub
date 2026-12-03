// Shows which mode the app is in, and whether that came from detection or a manual override.

export function ModeIndicator({ mode, source, endpoint }) {
  const label = mode === 'hub' ? 'Hub' : 'P2P';
  const detail = mode === 'hub' ? `Connected to ${endpoint}` : 'No hub found: working peer to peer';
  const via = source === 'override' ? ' (manual)' : '';
  return (
    <span class={`badge ${mode}`} title={detail + via} aria-label={`Mode: ${label}${via}. ${detail}`}>
      {label}
      {via}
    </span>
  );
}

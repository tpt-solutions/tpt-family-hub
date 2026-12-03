// Loader for the tpt-family-mesh-core WebAssembly module (TPT Solutions, MIT OR Apache-2.0).
// The module is initialised once and shared. Callers await loadMesh() before use.

import init, * as wasm from 'tpt-family-mesh-core';

let ready = null;

/**
 * Load and initialise the mesh WebAssembly module.
 * @returns {Promise<typeof wasm>}
 */
export function loadMesh() {
  if (!ready) {
    ready = init().then(() => wasm);
  }
  return ready;
}

// The Mac client requires the system file transfer tool at preflight.
export async function runPack() {
  throw new Error('File transfer is unavailable on this system. Check the installation and try again.');
}

import { execFile } from "node:child_process";
import { networkInterfaces } from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** IPv4 addresses this machine holds, which a sandbox may be able to dial. */
function hostAddresses() {
  const addresses = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) {
        addresses.push(entry.address);
      }
    }
  }
  return addresses;
}

/**
 * Ask a container built from the runner image which address reaches the
 * tunnel port on this machine, or return undefined when none does.
 *
 * `host.docker.internal` is the right answer where Docker maps it to the host,
 * which is what the Docker backend assumes. It is the wrong answer for a
 * rootless daemon: there it resolves to the rootless bridge gateway, a
 * namespace this process does not bind in, and every runner fails to register.
 * The address mapping is the one the Docker backend adds, so the container
 * asks the question the sandboxes are about to ask. The image installs
 * python3 but no netcat, so the connect test is a python program with a
 * deadline, not `nc -z`: the wrong tool here answers nothing and silently
 * leaves the default in place.
 */
export async function probeTunnelAddress(port, runnerImage) {
  const candidates = ["host.docker.internal", ...hostAddresses()];
  const connect =
    "import socket,sys;" +
    "socket.setdefaulttimeout(2);" +
    "socket.create_connection((sys.argv[1],int(sys.argv[2]))).close()";
  const script = [
    'for address in "$@"; do',
    '  if python3 -c "$PROBE_CODE" "$address" "$PROBE_PORT" 2>/dev/null; then',
    '    printf %s "$address"',
    "    exit 0",
    "  fi",
    "done",
    "exit 1",
  ].join("\n");
  try {
    const { stdout } = await execFileAsync(
      "docker",
      [
        "run",
        "--rm",
        "--entrypoint",
        "sh",
        "--add-host",
        "host.docker.internal:host-gateway",
        "--env",
        `PROBE_CODE=${connect}`,
        "--env",
        `PROBE_PORT=${port}`,
        runnerImage,
        "-c",
        script,
        "probe",
        ...candidates,
      ],
      { timeout: 60_000 },
    );
    const address = stdout.trim();
    return candidates.includes(address) ? address : undefined;
  } catch {
    // An image without the tools to probe, or a daemon that refuses this
    // container, is not a reason to fail a run: the default may still work.
    return undefined;
  }
}

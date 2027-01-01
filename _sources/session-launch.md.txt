# Start agents locally

Use **Copy task ID** in Projects or the session connection dialog. Open the
agent on your own device and paste the ID into your chosen session. PCP does
not launch an agent, probe a local service or open a native app. Session rows
link to the online recording. Task IDs identify work and grant no permissions.

## Upgrade older clients

Stop old PCP launchers and execution runners. Update the local plugins and
the OpenClaw gateway before relying on this boundary. Remove any automatic
startup entries for the retired helpers. A server upgrade alone cannot revoke
capabilities of old clients if the server is compromised.

The server rejects old launch tickets and execution grants. Local registration,
sync and read-only context still use the account's existing authorization.

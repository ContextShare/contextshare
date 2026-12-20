// Finite channel vocabulary. Never copy a dynamically registered tool name.
const groups = {
  exec_command: "exec bash shell shell_command exec_command",
  write_stdin: "process write_stdin",
  read_file: "read read_file",
  list_dir: "ls list list_dir",
  apply_patch: "write write_file edit edit_file apply_patch patch",
  search: "grep glob find search memory_search memory_get pcp_search pcp_context",
  web: "web_fetch web_search webfetch websearch",
  browser: "browser",
  agent: "sessions_spawn sessions_yield sessions_list sessions_history sessions_send subagents agents_list session_status",
  image: "image image_generate pcp_attachment",
  other: "message canvas nodes cron gateway tts pdf music_generate video_generate",
};
const kinds = new Map(Object.entries(groups).flatMap(([kind, names]) =>
  names.split(" ").map(name => [name, kind])));
export function channelToolKind(name) {
  return kinds.get(name);
}

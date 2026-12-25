// Only installed on explicit request in the interactive session. No profile writes.
export const shellHooks = {
  Bash: ' __postern_prompt(){ local s=$?; printf \'\\033]133;D;%s\\007\\033]633;P;Cwd=%s\\007\\033]133;A\\007\' "$s" "$PWD"; return "$s"; }; if [[ $PROMPT_COMMAND != *__postern_prompt* ]]; then PROMPT_COMMAND="__postern_prompt; $PROMPT_COMMAND"; PS1+=$\'\\[\\e]133;B\\a\\]\'; PS0+=$\'\\e]133;C\\a\'; fi',
  Zsh: " autoload -Uz add-zsh-hook; __postern_precmd(){ local s=$?; printf '\\033]133;D;%s\\007\\033]633;P;Cwd=%s\\007\\033]133;A\\007' \"$s\" \"$PWD\"; }; __postern_preexec(){ printf '\\033]133;C\\007'; }; add-zsh-hook precmd __postern_precmd; add-zsh-hook preexec __postern_preexec; [[ $PROMPT == *'133;B'* ]] || PROMPT+=$'%{\\e]133;B\\a%}'",
  Fish: " if not functions -q __postern_prompt; functions -c fish_prompt __postern_prompt; function fish_prompt; __postern_prompt; printf '\\e]133;B\\a'; end; end; function __postern_pre --on-event fish_preexec; printf '\\e]133;C\\a'; end; function __postern_post --on-event fish_postexec; printf '\\e]133;D;%s\\a' $status; end; function __postern_pwd --on-event fish_prompt; printf '\\e]633;P;Cwd=%s\\a\\e]133;A\\a' \"$PWD\"; end",
  PowerShell:
    'if (-not $global:PosternOriginalPrompt) { $global:PosternOriginalPrompt = $function:prompt; function global:prompt { $ok=$?; $s=if($ok){0}elseif($LASTEXITCODE){$LASTEXITCODE}else{1}; $e=[char]27; $b=[char]7; "$e]133;D;$s$b$e]633;P;Cwd=$($PWD.Path)$b$e]133;A$b$(& $global:PosternOriginalPrompt)$e]133;B$b" } }'
} as const
export type ShellName = keyof typeof shellHooks
export type ShellStatus = { cwd?: string; running?: boolean; exit?: number; elapsed?: number; integrated?: boolean }
export function validDirectory(path: string) {
  return path.length <= 4096 && /^(\/|[a-z]:[\\/])/i.test(path) && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(path)
}
export function directoryFromOsc(code: number, data: string) {
  try {
    const dir =
      code === 7 && data.startsWith('file://')
        ? decodeURIComponent(new URL(data).pathname)
        : code === 633 && data.startsWith('P;Cwd=')
          ? data.slice(6)
          : ''
    return validDirectory(dir) ? dir : undefined
  } catch {
    return undefined
  }
}

export function directoryCommand(cwd: string, shell: ShellName) {
  if (!validDirectory(cwd)) throw new Error('目录路径无效。')
  if (shell === 'PowerShell') return "Set-Location -LiteralPath '" + cwd.replaceAll("'", "''") + "'"
  if (!cwd.startsWith('/')) throw new Error('请为此路径选择 PowerShell。')
  const quoted = shell === 'Fish' ? cwd.replaceAll('\\', '\\\\').replaceAll("'", "\\'") : cwd.replaceAll("'", "'\\''")
  return "cd -- '" + quoted + "'"
}

const dictionary: Record<string, string> = {
  ls: '-a -l -la -lh -lah -lt -ltr -R --all --recursive --human-readable',
  cd: '.. ../ ~/ /',
  cat: '-n -b -s --show-all',
  tail: '-f -n -F --lines --follow',
  head: '-n -c --lines',
  grep: '-i -r -n -v -E -F --color --include --exclude --recursive --ignore-case --line-number',
  find: '-name -type -size -mtime -maxdepth -mindepth -print',
  du: '-sh -h --max-depth --human-readable',
  df: '-h -T -i --human-readable',
  tar: '-xzf -czf -tf -C --exclude',
  rsync: '-av -avz --progress --dry-run --exclude',
  ssh: '-p -i -L -R -D -J -N -v -V',
  git: 'status branch log diff add commit push pull fetch switch checkout merge restore stash remote tag show rebase clone',
  'git log': '--oneline --graph --decorate --all --stat --author --since',
  'git status': '--short --branch --porcelain',
  'git diff': '--stat --cached --staged --name-only --color',
  'git commit': '-m --message --amend --no-edit',
  docker:
    'ps images logs exec run build compose inspect stats restart start stop pull push network volume version info',
  'docker ps': '-a -q --all --filter --format --no-trunc',
  'docker logs': '-f --follow --tail --since --until --timestamps',
  'docker exec': '-i -t -it --user --workdir',
  'docker compose': 'up down logs ps restart pull build config exec',
  'docker compose up': '-d --detach --build --wait --no-deps',
  'docker compose logs': '-f --follow --tail --since',
  kubectl: 'get describe logs apply exec config rollout top explain version',
  'kubectl get': 'pods services deployments nodes namespaces events ingress -A -n -o --all-namespaces --watch',
  'kubectl logs': '-f --follow --previous --tail --since --all-containers',
  systemctl: 'status list-units show start stop restart enable disable daemon-reload',
  journalctl: '-u -f -n -b --since --until --follow --unit --no-pager',
  curl: '-I -L -o --head --location --output --silent --show-error',
  npm: 'run install ci test start build audit outdated',
  'Get-ChildItem': '-Path -Recurse -Force -Filter -File -Directory'
}
export function argumentHints(line: string) {
  if (!line || /[\p{Cc}|;&\x60$<>'"]/u.test(line)) return []
  const offset = line.lastIndexOf(' ') + 1
  const lead = line.slice(0, offset),
    last = line.slice(offset)
  const words = lead.trim().split(/\s+/)
  if (words[0] === 'sudo') words.shift()
  if (!offset) return Object.keys(dictionary).filter((s) => !s.includes(' ') && s.startsWith(last) && s !== last)
  for (let i = Math.min(3, words.length); i > 0; i--) {
    const key = words.slice(0, i).join(' ')
    if (!Object.hasOwn(dictionary, key)) continue
    return dictionary[key]
      .split(' ')
      .filter((s) => s.startsWith(last) && s !== last && !words.includes(s))
      .map((s) => lead + s)
  }
  return []
}

export function pathRequest(line: string, cwd?: string) {
  if (!line.includes(' ') || /[\p{Cc}|;&\x60$<>'"\\]/u.test(line)) return
  const start = line.lastIndexOf(' ') + 1,
    token = line.slice(start)
  if (!token || token.startsWith('-')) return
  const slash = token.lastIndexOf('/') + 1,
    root = token.slice(0, slash)
  if (!root && !/^(?:cd|ls|cat|head|tail|du|less|more|vim?|nano|stat|file|mkdir|cp|mv|source|grep|find)\s/.test(line))
    return
  if (root.startsWith('~') && !root.startsWith('~/')) return
  const base = root.startsWith('/') ? '' : root.startsWith('~/') ? '~' : cwd
  if (base === undefined || (root.startsWith('/') === false && !root.startsWith('~/') && !cwd?.startsWith('/'))) return
  const path = base === '~' ? root : base ? base.replace(/\/$/, '') + '/' + root : root
  return { path, lead: line.slice(0, start + slash), partial: token.slice(slash), directories: line.startsWith('cd ') }
}

export function pathHints(
  request: NonNullable<ReturnType<typeof pathRequest>>,
  files: { name: string; isDirectory: boolean }[]
) {
  const { directories, lead, partial } = request
  return files
    .filter(
      (f) =>
        (!directories || f.isDirectory) &&
        f.name.startsWith(partial) &&
        (!f.name.startsWith('.') || partial.startsWith('.')) &&
        f.name !== '.' &&
        f.name !== '..' &&
        !/[\p{Cc}\p{Cf}/\u2028\u2029]/u.test(f.name)
    )
    .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
    .slice(0, 8)
    .map((f) => lead + f.name.replace(/[^\p{L}\p{N}._+-]/gu, '\\$&') + (f.isDirectory ? '/' : ''))
}

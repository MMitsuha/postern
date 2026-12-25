// Local includes in an unpushed checkout aren't visible to GitLab CI Lint.
// Inline only the top-level fragments. GitLab still resolves extends, rules and needs.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { dump, load } from 'js-yaml'

export function pipeline() {
  const { include, ...config } = load(readFileSync('.gitlab-ci.yml', 'utf8'))
  for (const { local } of include) {
    const fragment = load(readFileSync(local, 'utf8'))
    for (const [name, value] of Object.entries(fragment)) {
      if (name === 'include' || Object.hasOwn(config, name)) throw new Error('Unexpected CI key in ' + local + ': ' + name)
      config[name] = value
    }
  }
  return config
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(dump(pipeline(), { noRefs: true, lineWidth: -1 }))
}

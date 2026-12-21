// Testi dell'interfaccia nei file JS (letti con acorn): stringhe e template literal.
// Un template `Tra ${n} min` diventa «Tra {0} min»; i template annidati si leggono a parte.
// Uso: node importer/i18n_extract.mjs file1.js file2.js …  → JSON {strings:[], templates:[]}
import { createRequire } from 'module'
import fs from 'fs'
const require = createRequire(new URL('../app/package.json', import.meta.url))
const acorn = require('acorn')
const walk = require('acorn-walk')
const strings = new Set(), templates = new Set()
for (const f of process.argv.slice(2)) {
  const ast = acorn.parse(fs.readFileSync(f, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' })
  walk.full(ast, (node) => {
    if (node.type === 'Literal' && typeof node.value === 'string') strings.add(node.value)
    else if (node.type === 'TemplateLiteral') {
      let t = ''
      node.quasis.forEach((q, i) => { t += q.value.cooked ?? q.value.raw; if (i < node.expressions.length) t += `{${i}}` })
      if (node.expressions.length) templates.add(t); else strings.add(t)
    }
  })
}
process.stdout.write(JSON.stringify({ strings: [...strings], templates: [...templates] }))

import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // upstream/ is vendored third-party code (rubik_solver, MIT), kept as close to upstream as
  // possible so updates merge cleanly; it is type-checked and tested, not linted. See docs/UPSTREAM.md.
  globalIgnores(['dist', 'upstream']),
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      globals: globals.browser,
    },
  },
])

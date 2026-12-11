/**
 * Writes public/third-party-notices.txt (shipped with every build) from the licence files of the
 * vendored upstream project and of the packages bundled into the app. Run after updating upstream
 * or a runtime dependency:  npm run notices
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').trim();
const pkg = (name) => JSON.parse(read('node_modules', name, 'package.json'));
const upstream = JSON.parse(read('upstream', 'rubik_solver', 'UPSTREAM.json'));

const MIT = (holder) => `MIT License

Copyright (c) ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const sections = [
  {
    title: `rubik_solver (${upstream.repository}, commit ${upstream.commit})`,
    note: 'Scanner, cube model, solvers, translations and the Cube / Solve / Learn / Algorithms / Timer views (upstream/rubik_solver), partly adapted by CubeVision.',
    text: read('upstream', 'rubik_solver', 'LICENSE'),
  },
  {
    title: `cubejs ${pkg('cubejs').version} (https://github.com/ldez/cubejs)`,
    note: 'Kociemba two-phase solver, used for scrambles.',
    text: read('node_modules', 'cubejs', 'LICENSE'),
  },
  {
    title: `cubing.js ${pkg('cubing').version} (https://github.com/cubing/cubing.js)`,
    note:
      'Puzzle viewer (twisty-player) and puzzle geometry, bundled unmodified. Licensed "MPL-2.0 OR GPL-3.0-or-later"; CubeVision uses it under MPL-2.0. ' +
      `Source code of this exact version: https://www.npmjs.com/package/cubing/v/${pkg('cubing').version} and https://github.com/cubing/cubing.js`,
    text: 'This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.',
  },
  {
    title: `three.js ${pkg('three').version} (https://github.com/mrdoob/three.js)`,
    note: 'Used by cubing.js and by the Live Cube renderer (the same modules, one copy), bundled unmodified.',
    text: read('node_modules', 'three', 'LICENSE'),
  },
  {
    title: `@cubing/lazy-promise ${pkg('@cubing/lazy-promise').version} (https://codeberg.org/cubing/lazy-promise)`,
    note: 'Bundled as a dependency of cubing.js. The package declares the MIT licence and ships no licence file; the standard MIT text with its author follows.',
    text: MIT(pkg('@cubing/lazy-promise').author),
  },
  {
    title: `random-uint-below ${pkg('random-uint-below').version} (https://github.com/lgarron/random-uint-below.js)`,
    note: 'Bundled as a dependency of cubing.js.',
    text: read('node_modules', 'random-uint-below', 'LICENSE.md'),
  },
];

const out = [
  'CubeVision - third-party notices',
  '',
  'CubeVision includes the following third-party software. Full texts follow.',
  '',
  ...sections.flatMap((s) => ['='.repeat(78), s.title, s.note, '-'.repeat(78), s.text, '']),
].join('\n');

fs.writeFileSync(path.join(ROOT, 'public', 'third-party-notices.txt'), out + '\n');
console.log(`wrote public/third-party-notices.txt (${sections.length} components)`);

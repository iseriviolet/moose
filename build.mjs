import { build } from 'esbuild'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const read = (file) => readFileSync(file, 'utf8')
const base64 = (file) => readFileSync(file).toString('base64')
// The shareable source archive omits all audio, including sample narration.
const sounds = !existsSync('assets') ? {} : Object.fromEntries(
  Object.keys(JSON.parse(read('src/timing.json'))).map((id) => [
    id,
    'data:audio/mpeg;base64,' + base64('assets/' + id + '.mp3'),
  ]),
)
const { outputFiles } = await build({
  entryPoints: ['src/main.tsx'],
  bundle: true,
  loader: { '.gs': 'text' },
  write: false,
  jsx: 'automatic',
  minify: true,
  target: 'es2020',
  format: 'iife',
  legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"', __AUDIO__: JSON.stringify(sounds) },
})
const fonts = ['source-serif-4', 'dm-sans']
  .map((name) => {
    const folder = 'node_modules/@fontsource-variable/' + name + '/'
    return read(folder + 'standard.css')
      .split('/*')
      .filter((part) => part.startsWith(' ' + name + '-latin'))
      .map(
        (part) =>
          '/*' +
          part.replace(
            /url\(\.\/(.+?)\)/g,
            (_, src) => 'url(data:font/woff2;base64,' + base64(folder + src) + ')',
          ),
      )
      .join('\n')
  })
  .join('\n')
const katexDir = 'node_modules/katex/dist/'
const katexCss = read(katexDir + 'katex.min.css').replace(
  /url\(fonts\/([^)]+\.woff2)\) format\("woff2"\)(?:,url\(fonts\/[^)]+\) format\("[^"]+"\))*/g,
  (_, file) => `url(data:font/woff2;base64,${base64(katexDir + 'fonts/' + file)}) format("woff2")`,
)
const notices = [
  'react',
  'react-dom',
  'scheduler',
  'lucide-react',
  'katex',
  '@fontsource-variable/source-serif-4',
  '@fontsource-variable/dm-sans',
]
  .map((lib) => lib + '\n' + read('node_modules/' + lib + '/LICENSE'))
  .join('\n\n')
const bundle = `<!doctype html>
<html lang="en" data-theme="dark"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>moose · study library</title>
<link rel="icon" type="image/png" sizes="32x32" href="data:image/png;base64,${base64('icons/32x32.png')}">
<link rel="icon" type="image/svg+xml" sizes="any" href="data:image/svg+xml,${encodeURIComponent(read('icons/favicon.svg').trim())}">
<link rel="apple-touch-icon" sizes="180x180" href="data:image/png;base64,${base64('icons/apple-touch-icon.png')}">
<link rel="stylesheet" href="./app.css">
</head><body><div id="root"></div><noscript>enable javascript to open moose.</noscript>
<script src="./app.js"></script>
<!-- ${notices.replaceAll('--', '- -')} -->
</body></html>`
const css = [
  fonts,
  katexCss,
  ...['moose', 'themes', 'study', 'responsive', 'calendar', 'drive', 'import', 'visuals'].map((name) => read('src/' + name + '.css')),
].join('\n')
mkdirSync('dist', { recursive: true })
writeFileSync('dist/index.html', bundle)
writeFileSync('dist/app.css', css)
writeFileSync('dist/app.js', outputFiles[0].contents)
console.log('built native assets in dist/')


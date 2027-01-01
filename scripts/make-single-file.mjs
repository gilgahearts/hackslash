// dist のJS/CSSを1枚のHTMLへ埋め込む（TAKAへ渡す単一ファイル成果物用）
// 使い方: npm run build && node scripts/make-single-file.mjs [出力先]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const out = process.argv[2] ?? 'dist/single.html';
const assets = readdirSync('dist/assets');
const jsFile = assets.find((f) => f.endsWith('.js'));
const cssFile = assets.find((f) => f.endsWith('.css'));
if (!jsFile || !cssFile) throw new Error('dist/assets にJS/CSSがありません。先に npm run build');
const js = readFileSync(join('dist/assets', jsFile), 'utf8').replaceAll('</script', '<\\/script');
const css = readFileSync(join('dist/assets', cssFile), 'utf8');
const html = `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>主砲ハクスラ</title>
    <style>${css}</style>
  </head>
  <body>
    <div id="app"></div>
    <script type="module">${js}</script>
  </body>
</html>
`;
writeFileSync(out, html);
console.log(`wrote ${out} (${html.length} bytes)`);

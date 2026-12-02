<!-- Generated from docs/content/viewer/quick-start.mdx and docs/content/viewer/features/index.mdx by docs/content/scripts/readmes.mjs. Edit there, then run `pnpm readme:sync`. -->

# @embedpdf/viewer

A complete PDF viewer for any web page: one element with toolbars, annotations, forms and signatures, with the PDF engine built in.

## Quick start

This guide adds the viewer to your app, then makes it yours in four small steps. Each step works on
its own, so stop whenever it's enough.

### 1. Install

**`install.html`**

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/@embedpdf/viewer@3/dist/embedpdf.js"></script>
```

The package brings everything: the toolbar and panels, the PDF engine, and its WebAssembly, which
your build serves from your own site.

### 2. Show a PDF

Give the viewer a document and a height:

**`first.html`**

```html
<embedpdf-viewer src="https://www.embedpdf.com/pdfs/welcome.pdf" style="height: 100vh"></embedpdf-viewer>

<script type="module" src="https://cdn.jsdelivr.net/npm/@embedpdf/viewer@3/dist/embedpdf.js"></script>
```

The viewer fills the box you give it, so it needs a height: a fixed one, `100vh`, or the rest of a
flex layout. People can now scroll, zoom, search, select text, annotate, fill in forms, sign and
download.

## All features

Most features are on from the start; measuring, redaction, building forms and snapshots wait until
you turn them on. Turn features on or off with `features`, by the name in the first column:

```js
{ features: { measurement: true, redaction: true, comments: false } }
```

| Feature       | What people can do                                                                           | On from the start | Settings                                                                                                    |
| :------------ | :------------------------------------------------------------------------------------------- | :---------------- | :---------------------------------------------------------------------------------------------------------- |
| `annotations` | Highlight, underline and strike out text; draw; add notes, text boxes and callouts           | yes               | [Annotations](https://www.embedpdf.com/docs/viewer/vanilla/features/annotations)                            |
| `shapes`      | Draw rectangles, circles, lines, arrows and polygons                                         | yes               | [Annotations](https://www.embedpdf.com/docs/viewer/vanilla/features/annotations#the-tools)                  |
| `comments`    | Comment on annotations and reply, in a panel with every thread                               | yes               | [Annotations](https://www.embedpdf.com/docs/viewer/vanilla/features/annotations#comments)                   |
| `stamps`      | Place stamps: the standard ones, their own, or images                                        | yes               | [Annotations](https://www.embedpdf.com/docs/viewer/vanilla/features/annotations#stamps)                     |
| `signatures`  | Draw, type or upload a signature; sign fields; check signatures                              | yes               | [Forms & signatures](https://www.embedpdf.com/docs/viewer/vanilla/features/forms-and-signatures#signatures) |
| `forms`       | Fill in forms; build them in the Form mode                                                   | Filling only      | [Forms & signatures](https://www.embedpdf.com/docs/viewer/vanilla/features/forms-and-signatures)            |
| `redaction`   | Mark text and areas, then remove them from the file for good                                 | no                | [Annotations](https://www.embedpdf.com/docs/viewer/vanilla/features/annotations#redaction)                  |
| `measurement` | Measure distances, perimeters and areas at the drawing's scale                               | no                | [Annotations](https://www.embedpdf.com/docs/viewer/vanilla/features/annotations#measurements)               |
| `pages`       | Rotate, move, insert, duplicate and delete pages in the thumbnails panel, each step undoable | yes               | [Panels](https://www.embedpdf.com/docs/viewer/vanilla/customize/panels#organize-pages)                      |
| `attachments` | See, save, attach and remove files inside the PDF                                            | yes               | [Panels](https://www.embedpdf.com/docs/viewer/vanilla/customize/panels#the-attachments)                     |
| `search`      | Find text, with every match highlighted and listed                                           | yes               | [`plugins.search`](https://www.embedpdf.com/docs/headless/react/text/search#settings)                       |
| `text`        | Select and copy text                                                                         | yes               | [`plugins.selection`](https://www.embedpdf.com/docs/headless/react/text/selection#settings)                 |
| `snapshots`   | Copy or save part of a page as a picture                                                     | no                | [Documents](https://www.embedpdf.com/docs/viewer/vanilla/documents#take-a-snapshot)                         |
| `thumbnails`  | A picture of every page, to jump around                                                      | yes               | [Panels](https://www.embedpdf.com/docs/viewer/vanilla/customize/panels)                                     |
| `outline`     | The document's table of contents                                                             | yes               | [Panels](https://www.embedpdf.com/docs/viewer/vanilla/customize/panels)                                     |
| `documents`   | Open other files (with the local engine), download, print, several documents in tabs         | yes               | [Documents](https://www.embedpdf.com/docs/viewer/vanilla/documents)                                         |

## Experimental HTTP range source

On this branch the local viewer can give PDFium random access to an HTTP resource.

```js
EmbedPDF.init({
  target: '#viewer',
  src: { kind: 'rangeUrl', url: new URL('/files/report.pdf', location.href).href },
});
```

The dedicated PDFium worker reads 64 KiB blocks into an 8 MiB cache. Opening a page, zooming, editing or inspecting signatures can trigger further reads. The source may be an ordinary PDF or a linearised one. Ordinary string URLs still use the viewer's configured fetch. Use a URL the worker can access directly when selecting the experimental input. A main-thread fetch hook that attaches a bearer token does not authorise the worker's requests.

Serve stable identity-encoded bytes, HTTP 206, an accurate Content-Range and a strong ETag. Subsequent requests pin that validator with If-Match. For another origin, allow GET and the Range and If-Match request headers and expose Content-Range and ETag through CORS. A server that answers the initial request with 200 supplies the whole document once. A partial response without a strong validator requires a separate full GET. A changed or malformed subsequent response invalidates the open source.

The editor checks the reconciled form model at open. Any field, including a page-only widget recovered as a field, keeps the usual digital-signature inspection. When that model contains zero fields, the signature plugin can leave its revision-history snapshot idle. Calling `viewer.get('signature').refresh()` explicitly loads it. The worker continues to provide the full snapshot on `doc.signatures.list()`. A change to the field set activates the plugin's normal inspection. Opening a document with fields or requesting its complete history can consequently require the whole file.

The [Chromium qualification](../../../tooling/bundler-matrix/README.md#linearised-pdf-range-loading) measures PDF transfer separately at the first picture, while idle and after navigation. It includes a reproducible large-file generator.

## Documentation

- [Quick start](https://www.embedpdf.com/docs/viewer/vanilla/quick-start): Install the viewer, show a PDF, give it your color and your own button, put your own component in the toolbar, and talk to it from code.
- [Setup](https://www.embedpdf.com/docs/viewer/vanilla/setup): Sizing, server-side rendering, the engine, and several viewers on a page.
- [Layout](https://www.embedpdf.com/docs/viewer/vanilla/customize/layout): Toolbars at the bottom, on the side, floating, or several at once.
- [Theming](https://www.embedpdf.com/docs/viewer/vanilla/customize/theming): Your colors, light and dark, and the look of every part.

## License

Apache-2.0

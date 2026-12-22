---
name: NeoViet 360
description: Ngân hàng số trên nền trắng, một màu xanh, chữ đen và những đường kẻ mảnh.
colors:
  page: "#ffffff"
  band: "#ebfbf1"
  ink: "#05080c"
  ink-2: "#4a4e51"
  line: "#e3e6e8"
  line-green: "#dcede3"
  hover: "#f3faf6"
  tag: "#d8e9e0"
  ring: "#e7fbec"
  avatar: "#cbf6d5"
  green: "#05653f"
  green-hover: "#04532f"
  green-ink: "#00441e"
  warn: "#8a4b00"
  warn-bg: "#fff2df"
  bad: "#b3261e"
  bad-hover: "#8f1d17"
  bad-bg: "#fdeceb"
  chart-1: "#0b7a4d"
  chart-2: "#c77700"
  chart-3: "#2f6fb3"
  chart-4: "#a8456b"
  chart-5: "#7a8b1f"
  chart-6: "#6f5aa8"
  chart-rest: "#8b9296"
typography:
  figure: { fontFamily: "Reddit Sans, system-ui, sans-serif", fontSize: "56px", fontWeight: 800 }
  title: { fontFamily: "Reddit Sans, system-ui, sans-serif", fontSize: "36px", fontWeight: 800 }
  section: { fontFamily: "Reddit Sans, system-ui, sans-serif", fontSize: "25px", fontWeight: 700 }
  row: { fontFamily: "Reddit Sans, system-ui, sans-serif", fontSize: "18px", fontWeight: 600 }
  body: { fontFamily: "Reddit Sans, system-ui, sans-serif", fontSize: "17px", fontWeight: 400 }
  small: { fontFamily: "Reddit Sans, system-ui, sans-serif", fontSize: "15px", fontWeight: 400 }
rounded:
  tag: "6px"
  control: "10px"
  box: "14px"
  sheet: "18px"
spacing:
  gutter-phone: "17px"
  gutter-desktop: "44px"
  gap-phone: "32px"
  gap-desktop: "44px"
components:
  button-main: { backgroundColor: "{colors.green}", textColor: "{colors.page}", rounded: "{rounded.control}" }
  button-main-hover: { backgroundColor: "{colors.green-hover}" }
  button: { backgroundColor: "{colors.page}", textColor: "{colors.ink}", rounded: "{rounded.control}" }
  status-ok: { backgroundColor: "{colors.ring}", textColor: "{colors.green-ink}", rounded: "{rounded.tag}" }
  status-warn: { backgroundColor: "{colors.warn-bg}", textColor: "{colors.warn}", rounded: "{rounded.tag}" }
  status-bad: { backgroundColor: "{colors.bad-bg}", textColor: "{colors.bad}", rounded: "{rounded.tag}" }
---

# Design System: NeoViet 360

## Overview

White paper, black figures, one green. The reader should find the number and the next action at once; everything else steps back. Lists are rows split by hairlines, not boxes in boxes. The mint band appears only behind the one figure a page is about.

The approved home page (`docs/ui-after/home/`) is the reference. `docs/ui-after/shared/components-1440.png` shows every shared part on one sheet.

Where things live:

| File | Holds |
| --- | --- |
| `styles/tokens.css` | every value: `--nv-*`. The only place with a hex (the page theme colour in `index.html` and `manifest.json` aside) |
| `styles/components.css` | the look of the shared parts, all under a `.nv` root |
| `styles/shell.css` | top bar, phone bar, "Thêm", home, sign in |
| `styles/pages/*.css` | what only one group of pages needs |
| `tailwind.config.js` | layout utilities only: spacing, flex, grid. No colours, shadows or blur |
| `utils/money-input.js` | `MoneyInput.*`, amounts grouped while typing |
| `components/UI.js` | `UI.*`, plain functions that return HTML strings |
| `components/ChartTheme.js` | `ChartTheme.*`, the look of Chart.js |
| `components/Icons.js` | `NvIcons`, the only icon set |
| `utils/monthly.js` | `Monthly.*`, income and spending per month |

Tailwind is compiled: after adding a Tailwind class run `npm run build:css`. New pages should hardly need any.

## Colors

- **Green** `--nv-green`: the main button and the focus ring. `--nv-green-ink`: links, icons, money in.
- **Ink** `--nv-ink`: text and money out. `--nv-ink-2`: secondary text and field borders. Nothing lighter than that carries text.
- **Mint** `--nv-band`: behind one figure per page, and notices. `--nv-ring`: icon circles.
- **Status**: `--nv-warn` and `--nv-bad`, each with a `-bg`. Always next to words, never as decoration. Spending is not an error, so it is not red.
- **Charts**: `--nv-chart-1` to `-6` in that order, `--nv-chart-rest` for "Khác" or the period compared with. The order passes the colour-blind check on white.

## Typography

Reddit Sans, served from `public/fonts/`. One family; weight and size do the work.

| Token | Phone | From 600px | From 1000px | Use |
| --- | --- | --- | --- | --- |
| `--nv-t-figure` | 34 | 44 | 56 | the one number of a page |
| `--nv-t-title` | 26 | 30 | 36 | `h1` |
| `--nv-t-section` | 20 | 22 | 25 | `h2` |
| `--nv-t-row` | 16.6 | 16.6 | 18 | names and amounts in rows |
| `--nv-t-body` | 16 | 16 | 17 | text, fields, buttons |
| `--nv-t-small` | 14 | 14 | 15 | notes; the smallest size |

Sentence case, no letter-spaced capitals. Amounts read `1.250.000 ₫`, with `−` or `+` in front. The home page keeps its own larger scale in `shell.css`; do not copy it.

## Layout

- `UI.page()` centres a page at 1440px at most, with `--nv-gutter` at the edges. `{ narrow: true }` is for forms and settings.
- Order: page head, the figure, then sections `--nv-gap` apart. The main thing goes first.
- `.nv-split` puts two columns side by side from 1000px, with a hairline between; on a phone they stack.
- The bars stay in place: leave no fixed element at the bottom of a page.
- Check 360, 390, 768 and 1440 wide. Tables scroll inside `.nv-table-box`; the page itself never scrolls sideways.

## Elevation & Depth

Flat. `--nv-shadow` is only for what floats above the page: panels, dialogs, toasts. No glow, blur, gradients or photos.

## Shapes

`--nv-r-tag` 6 for labels, `--nv-r` 10 for buttons and fields, `--nv-r-box` 14 for the few framed areas, `--nv-r-sheet` 18 for the top of phone sheets. Circles only for icons and initials.

## Components

A whole page:

```js
container.innerHTML = UI.page(`
  ${UI.pageHead({ title: 'Lịch sử', actions: UI.button('Xuất CSV', { icon: 'download', id: 'btn-export' }) })}
  ${UI.section({ title: 'Gần đây', actions: UI.moreLink('activity', 'Xem tất cả'), body: UI.rows(UI.newest(5).map((tx) => UI.txRow(tx))) })}
`);
```

Helpers escape the text they are given. Where they take HTML (`body`, `actions`, `end`, `lead`, `suffix`, `action`, `{ html }`, and `attrs`), escape user data yourself with `UI.esc()`.

**Page head** `UI.pageHead({ title, note, back, actions })`. `back` is the route to fall back on; leave it out on pages of the main menu.

**Rows** `UI.row({ icon | lead, title, note, value, valueNote, end, go | tap, attrs })` inside `UI.rows([...])`. `UI.txRow(tx)` is the row for a transaction and opens its details. `UI.facts([[label, value], ...])` is for label and value pairs.

**Buttons** `UI.button(label, { kind, icon, id, go, block, attrs })`. `kind: 'main'` once per view, none for the rest, `'quiet'` for a light one, `'danger'`, and `'danger-main'` for the last step of something that cannot be undone. While working: `const ready = UI.busy(button, 'Đang chuyển…')`, then `ready()`.

**Fields** `UI.field({ id, label, type, value, help, error, options, money, suffix, attrs })`, in a `<form class="nv-form">`. `money: true` groups the digits while typing: read the number with `MoneyInput.read(input)`, never `Number(input.value)`, and do not repeat the amount under the field. A `date` field shows the chosen day in Vietnamese words. Errors go under the field with `UI.fieldError(id, message)`; an empty message clears it. Never use the placeholder as the label.

**Choices** `UI.tabs({ label, items: [['all', 'Tất cả']], active, attr: 'data-filter' })`, and `UI.setTab(button)` on click. `UI.toggle()` and `UI.setToggle(el, on)` for on and off.

**Status** `UI.status('Thành công', 'ok')`, tones `ok | warn | bad`, grey when empty. `UI.txStatus(tx)`. Anything simulated carries `UI.simulated()`.

**Amounts** `UI.amount(value, { size: 'lg', sign: true })`, `UI.money(value, currency)`, `UI.signed(tx)`. Never add currencies together. `UI.meter(used, limit, label)` turns amber over 80% and red over 100%; `UI.share(percent, label)` has no warning colours.

**States**, all four on every page that loads data:

```js
UI.loading(3)
UI.empty('Chưa có mục tiêu nào', { text: 'Tạo mục tiêu đầu tiên để bắt đầu.', action: UI.button('Tạo mục tiêu', { kind: 'main' }) })
UI.problem('Chưa tải được giao dịch', { retryId: 'btn-retry' })
UI.notice(UI.errorText(error), { tone: 'bad' })
```

**Dialogs** `UI.dialog({ title, body, actions, size })`: a sheet from the bottom on phones, a box in the middle from 600px. Main button last. Escape, the backdrop, the X and `data-do="close"` close it, and focus returns to the opener. `Toast.success(message)` is for results that need no answer; an error that needs fixing stays on the page.

**Links** `data-go="route"` opens a route and `data-tx="index"` a transaction, anywhere under `.nv`; `UI.link()`, `UI.moreLink()` and `go:` write them.

**Icons** `UI.icon('wallet')`, 1.75 stroke, in the colour of the text. To add one, copy its paths from lucide.dev into `components/Icons.js`. An icon alone in a button needs an `aria-label`.

**People** `UI.avatar(name)`: initials, no outside image service.

**Charts**

```js
new Chart(canvas, {
  type: 'bar',
  data: { labels, datasets: [ChartTheme.bar('Thu nhập', income), ChartTheme.bar('Chi tiêu', spent, { n: 2 })] },
  options: ChartTheme.options({ legend: true })
});
```

Put the canvas in `<div class="nv-chart">`, give it `role="img"` and an `aria-label`, and show the same numbers in rows or a table. One axis per chart; a rate and an amount are two charts. A legend from two series on.

## Do's and Don'ts

Do
- Name the period next to a total: "tháng 6/2026, đến ngày 14/6". `Monthly.latest(state.transactions)` finds the newest month with data.
- Write what a button does: "Chuyển tiền", not "Xác nhận".
- Keep touch targets at 44px and the green focus ring.
- Show content at once. Motion is 160 to 250 ms and off under `prefers-reduced-motion`.

Don't
- Write a hex, a font size or a shadow in a page.
- Put a box in a box, or give every section a frame.
- Use capitals, English labels or code names (`Data_Nodes`, `AI_Invest`) as headings.
- Show a number that is not computed from the data, or drop "Mô phỏng".
- Colour a number only to brighten the page.

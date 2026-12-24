# Moodboard design system

Minimal, monochrome, sharp corners. The interface stays neutral so the footage and images carry all the colour.

Tokens live in `frontend/src/tokens.css`; components in `frontend/src/styles.css`.

## Rules
- **Colour:** greys only. The exceptions are content: images, footage, the colour-filter swatches, palette dots,
  and canvas notes saved with a colour.
- **Corners:** square. Use `var(--radius)` (0) on anything with a corner.
- **State:** shown by contrast, line and weight, never hue. Selected: white outline. Primary: solid white.
  Destructive: 2px white outline that fills on hover. Error: underline or 2px border. Invalid: dashed outline.
- **Depth:** 1px lines first; `var(--shadow)` only for things that float (menus, dialogs, toasts).

## Scale
- **Greys:** `--bg` < `--surface` < `--raised` < `--hover` < `--active`; text is `--text`, `--dim`, `--faint`.
- **Type:** 13.5px base in `--font`; 12-12.5px secondary; 16-18px titles at weight 600; `--mono` for timecodes.
- **Controls:** `.btn`, `.btn.primary`, `.btn.ghost`, `.btn.danger`, `.icon-btn`, `.input`, `.select`, `.dialog`, `.card`.

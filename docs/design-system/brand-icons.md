# Ovelle Current icons

Current uses a custom outlined capital O with a tide line across its lower half.
The two icons preserve that silhouette and tide line, but are drawn for different
contexts.

- [Desktop icon](../../apps/desktop/build/icon.svg) layers a glass lens, rim
  highlights, and a tide reflection over a blue tile. Electron Builder derives
  the macOS and Windows package icons from this SVG. This is baked artwork, not
  a live backdrop material or an Icon Composer file.
- [Favicon](../../apps/web/public/favicon.svg) enlarges the O optically and drops
  the reflections so the mark remains legible at 16 px. The website also links
  to a 32 px PNG fallback. After editing the favicon SVG, regenerate the fallback
  from the repository root with the existing Sharp dependency:

  ```sh
  node --input-type=module -e 'import sharp from "sharp"; await sharp("apps/web/public/favicon.svg").resize(32, 32).png().toFile("apps/web/public/favicon-32.png")'
  ```

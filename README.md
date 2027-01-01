<h1 align='center'>
  hypr-monitor-ui
</h1>

<p align='center'>
  In-browser Hyprland 0.55+ monitor/workspace WYSIWYG editor
</p>

![Screenshot](./asset/screenshot.png)

Just download and open file [./hypr-monitor-ui.html](./hypr-monitor-ui.html) in any browser, optionally import your current setup, edit scene, and save lua config as standalone file.

## CDN-free version

Prebuilt script can be downloaded from releases tab: https://github.com/Familex/hypr-monitor-ui/releases/latest/download/hypr-monitor-ui.bash

Project uses Alpine.js and interact.js. You can build html file with vendored dependencies using this command:

```bash
npm ci && npm run bundle
```

Or if you have nix, you can wrap it like this:

```bash
nix-shell -p nodejs --run 'npm ci && npm run bundle'
```

Script builds [./hypr-monitor-ui.bundled.html](./hypr-monitor-ui.bundled.html) and [./hypr-monitor-ui.bash](./hypr-monitor-ui.bash) files.

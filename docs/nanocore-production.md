# NANOCORE — Orbital Arrival

Pure-code WebGL2 cinematic renderer. No Blender, no Three.js, no external
models, textures or videos. All geometry, materials, lighting and camera
paths are generated in JavaScript and GLSL.

## Environment result

- Blender: not installed.
- FFmpeg: not installed globally; Playwright FFmpeg (VP9 only) is used for preview WebM.
- GPU: Intel Arc 140V.
- Disk: ~591 GB free.

## Artifacts

- Renderer: `nanocore-cgi/index.html`, `nanocore-cgi/nanocore-cgi.js`
- 1080p WebM previews: `assets/nanocore/video/enter/nanocore-enter-1080p.webm`
  and `assets/nanocore/video/exit/nanocore-exit-1080p.webm`
- Website copies: `public/nanocore/video/enter/nanocore-enter-1080p.webm`
  and `public/nanocore/video/exit/nanocore-exit-1080p.webm`
- FFmpeg H.264 script: `scripts/encode-nanocore-video.ps1`

## Regenerate WebM previews

The frame renderer exposes `window.NANOCORE.renderFrameAt(timeSeconds, mode)`
with `mode` equal to `"enter"` or `"exit"`. Record it with a headless browser
that supports WebGL2 and Playwright video recording.

## Encode MP4 once full FFmpeg is installed

```powershell
scripts\encode-nanocore-video.ps1 -InputWebm assets\nanocore\video\enter\nanocore-enter-1080p.webm -OutputMp4 assets\nanocore\video\enter\nanocore-enter.mp4
scripts\encode-nanocore-video.ps1 -InputWebm assets\nanocore\video\exit\nanocore-exit-1080p.webm -OutputMp4 assets\nanocore\video\exit\nanocore-exit.mp4
```

The site currently plays the WebM files directly. Once MP4 files exist, switch
the `src` attributes in `src/components/NanocoreAmbient.astro`.

## Remaining limitation

The current WebM previews are generated with Playwright's VP8/VP9 encoder
because the bundled FFmpeg does not include libx264. H.264 MP4 output requires
installing a full FFmpeg build, then running the script above.

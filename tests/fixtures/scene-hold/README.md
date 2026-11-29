# Scene hold fixture

Published Parts 2.67.0 and Core 3.11.0 produce the three files in this directory.
`report.json` contains Parts' `scene.json` verbatim and binds the exact bytes of
`skeleton.model.json` by SHA-256. The model references one page, `skeleton.png`.

The generator uses the pinned public [Create composed-direction example][create]
for the character source and foreground. It uses Play's [eased camera input][eased]
and marked backdrop and adds an X/Y translation on `actor:placement` to `idle`.
The 128 × 128 stage, camera keys, and sampled backdrop quads match the eased
fixture. Use the eased fixture for the original row-13 control.

| Take | Camera | Scene-driven translations |
| --- | --- | --- |
| `idle` | 4 s loop, 49 sampled rows | `actor:placement`, `backdrop`, `foreground` |
| `shot` | 0.73 s one-shot, 10 sampled rows | `actor:placement`, `backdrop` |
| `actor:body_turn` | No view track | None |

The character's idle keys `actor:body_ctl.translatey`, a direct child of
`actor:placement`. `actor:body` descends from that child and carries all six
figure slots. `actor:face` is a rigid witness and `actor:torso` is a mesh.
The two plate slots are `backdrop` and `foreground`.

From the repository root, use Node.js, npm, Bun, curl, and tar.

```sh
node scripts/fixtures/scene-hold.mjs --check
```

The command fetches the pinned source archive and hash-locked npm packages,
runs Parts `assemble`, `rig`, `check`, and `compose` in scratch, then compares
the three fixture files byte for byte. Omit `--check` to regenerate the files.

[create]: https://github.com/rig-c/create/tree/ed949ef5a44e443a89f640ab0d6b8f8fac0ca1ae/templates/example-composed-direction
[eased]: ../scene-camera/eased/camera-eased.scene.json

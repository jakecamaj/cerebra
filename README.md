# Cerebra

**See your Obsidian vault as a rotating 3D hologram of a brain, spine, rib cage, arms, legs, organs and a beating heart.**

Your main note glows at the core of the brain. Notes linked to it fill the brain around it. Your second most important note lives in a beating heart, and the next ones in the lungs, liver, stomach, kidneys and intestines. Notes that aren't linked to the main note run down the spine, one vertebra per note, then along the ribs, so your skeleton grows as you write. Your hands hold what you are working on: the notes you opened and changed lately.

![Cerebra overview](images/cerebra-overview.png)

## Features

- **A real 3D anatomy hologram.** About 358,000 white points draw:
  - the brain: both hemispheres with folds and grooves, the cerebellum and the brainstem
  - the spine: the spinal cord, all 26 vertebrae with discs and bony processes, and the spinal nerves
  - the rib cage: 12 pairs of ribs, their cartilages and the sternum
  - the arms: collarbones, shoulder blades, upper arms, forearms, wrists and hands with every finger bone
  - the pelvis and legs: hip bones, thigh bones, kneecaps, shin bones (tibia and fibula) and feet with every toe bone
  - the organs: lungs with their airways, windpipe, diaphragm, liver, stomach, kidneys and intestines
  - the nervous system: the vagus and phrenic nerves, the nerves under the ribs, the sympathetic chains, nerves down the arms into the hands, and the femoral and sciatic nerves down the legs
  - Drag to rotate, scroll to zoom. It slowly turns by itself when you leave it alone.
- **The Main Note at the core.** The note in the middle of the brain is chosen in this order:
  1. the note you pick in settings
  2. a note with `brain: main` in its frontmatter
  3. a note called *Main Note*, *Home*, *Index* or *README*
  4. your most linked note
- **Brain notes.** Every note linked to the main note sits in the brain. The fewer links away it is, the nearer it sits to the core, and notes on the same branch of links stay together.
- **A coloured, beating heart.** It holds your *second main note*: the note with the most smaller notes linked to it.
  - It is the only coloured part: the arteries are red and the veins blue, and a pulse runs along the aorta and up the carotid arteries with every beat.
  - Its links to the brain are drawn in red.
- **Organ notes.** After the heart, your next most important notes (each linked to at least 2 smaller notes) go into the right lung, left lung, liver, stomach, right kidney, left kidney and intestines, in that order. Organ notes have dashed rings and always show their names. To choose one yourself, put `brain: liver` (or `lungs`, `left lung`, `stomach`, `kidneys`, `left kidney`, `intestines`) in a note's frontmatter.
- **Arm notes: what you use every day.**
  - The right arm holds the notes you **opened** lately (Obsidian's own recent files list).
  - The left arm holds the notes you **changed** lately (edited at least a minute after they were made).
  - The newest sit in the hand, then the wrist, forearm and upper arm. Each arm holds 8 notes by default (up to 28). Hover one to see when you changed it.
  - The arms update as you open and edit notes.
- **The spine fills as you write.**
  - Notes not linked to the main note sit on the vertebrae in the order you created them, from C1 at the top.
  - After 26 notes, the next ones fill the ribs pair by pair, from the top down (68 spots).
  - After that, the extra notes branch out along the spinal nerves.
  - A new note travels up the spinal cord to its place.
- **Spread out.** One button pulls everything apart into an exploded view, so every note is easy to see and read:
  - the brain halves and lobes fly apart
  - the vertebrae separate, with their discs floating in the gaps
  - the heart moves forward
  - the rib cage opens with its vertebrae and the organs float out around the body
  - the arms pull away from the shoulders, bone by bone, and the legs from the hips
  - Press it again and everything comes back together.
- **Synapse pulses.** Signals travel along your links, and the note they reach flashes.

![Brain close-up](images/cerebra-brain.png)

![The heart, rib cage, organ notes and an arm](images/cerebra-heart.png)

![Spread out](images/cerebra-spread.png)

## How to install

### From Obsidian (once it is approved)
Open **Settings → Community plugins → Browse**, search for **Cerebra**, install it and turn it on.

### With BRAT (before approval)
1. Install and turn on the **BRAT** community plugin.
2. Run the command **BRAT: Add a beta plugin for testing**.
3. Paste `https://github.com/jakecamaj/cerebra` and confirm.

### By hand
1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/jakecamaj/cerebra/releases/latest).
2. Put them in a folder called `cerebra` inside your vault's `.obsidian/plugins/` folder.
3. Restart Obsidian and turn on **Cerebra** in **Settings → Community plugins**.

## How to use it

- **Open it:** click **Cerebra** in the status bar (bottom right), or run **Cerebra: Open the 3D brain** from the command palette. It also opens once by itself after you install it.
- **Move around:** drag to rotate. Shift-drag or right-drag to pan. Scroll or pinch to zoom. Double-click empty space to fit the view.
- **Notes:**
  - **Hover** a note to see where it is, how many links away from the main note it is, and when you created it. Hold Cmd/Ctrl for Obsidian's page preview.
  - **Click** a note to open it (Cmd/Ctrl-click opens it in a new tab).
  - **Right-click** a note to make it the Main Note, put it in the heart, or focus on it.
- **Toolbar:** fit the brain, fit everything, focus the main note, auto-rotate on/off, **spread out**, cycle labels, pause pulses, make the open note the main note, settings, and a search box (press Enter to fly to a note).
- **Commands:**
  - Make the current note the Main Note
  - Put the current note in the heart
  - Spread out / bring back together
  - Show the current note in the brain

## Settings

- **Name:** what the plugin is called on its tab and status-bar button.
- **Main Note** and **Heart Note:** which notes go there. Leave them empty to pick automatically.
- **Heart:** show or hide the heart, heart and vein colours, heartbeat on/off, heart rate.
- **Body:** show or hide the rib cage, the organs, the arms, the pelvis and legs, and the nervous system; whether organs and arms hold notes; how many notes each arm holds.
- **Spine:**
  - which notes go down the spine: notes not linked to the main note, your newest notes, notes in chosen folders, or none
  - spine order: created, modified or name
- **Hologram:**
  - colour: white, cool silver, blue, night-vision green, amber or your accent colour
  - detail, i.e. how many points (lower it on slower devices)
  - brightness, glow, auto-rotate and rotation speed, scan line
  - note labels, note size, region and vertebra labels
- **Motion:**
  - pulses, breathing glow, the new-note animation
  - whether to follow your system's *Reduce motion* setting. It does by default; while it's on, the hologram stays still.
- **Notes:** folders to hide, and whether to always open notes in a new tab.

## Privacy and performance

Cerebra never reads the text of your notes. It sends nothing over the network and changes none of your files.

To draw the graph, it needs the list of every note in your vault, so Obsidian's automatic review notes that it "enumerates all files in the vault". Here is exactly what it uses:

- **The list of notes** (`vault.getMarkdownFiles`): each note's path, name, and created and modified dates. These place notes in the brain, on the spine and on the arms.
- **Links between notes** (`metadataCache.resolvedLinks`): Obsidian's own index of which notes link to which. These become the synapses.
- **Recently opened notes** (`workspace.getLastOpenFiles`): the paths of the notes Obsidian lists as recently opened, for the right arm.
- **Frontmatter** (`metadataCache.getFileCache`): only to look for `brain: main`, `brain: heart` or an organ such as `brain: liver`, which pin a note to the core, the heart or that organ.
- **Vault, index and file-open events:** to redraw when you create, change, rename, delete or open a note.

It does not open the text of any note, and it saves nothing except its own settings.

Every release file has a GitHub artifact attestation. To check that a downloaded `main.js` was built from this repository, run:

```bash
gh attestation verify main.js -R jakecamaj/cerebra
```

It draws everything itself on a canvas, without WebGL or other libraries. On a typical laptop a vault of about 900 notes draws in about 12 ms per frame with every body part on. If it feels slow on your device, lower **Detail** in settings, or turn off parts of the body under **Body**.

## Licence

[MIT](LICENSE)

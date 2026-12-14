# RelationMap for Obsidian

Turn your character notes into a relationship map you can arrange, keep and share.

![A RelationMap block in a note: the 13 characters of Pride and Prejudice, their relationships and three houses](docs/screenshots/pride-and-prejudice.png)

Put a `relationmap` code block in any note. The plugin reads the properties of your character notes, draws everyone and the links between them, and remembers where you dragged each person. It understands the property style of the Relations plugin, plain names, aliases and lists, so you do not have to rewrite your notes.

Desktop only for now: it has not been tested on Obsidian mobile yet.

## Quick start

1. Install RelationMap from **Settings → Community plugins** and turn it on.
2. Give a character note a relationship property, for example `friend: "[[Charlotte Lucas]]"` in Elizabeth Bennet's note.
3. Add an empty block to any note:

````
```relationmap
```
````

Or run the command **RelationMap: Create cast map**, which creates a `Cast map` note with an empty block.

To install by hand, copy `main.js`, `manifest.json` and `styles.css` from the latest release into `<your vault>/.obsidian/plugins/relationmap/`, then turn the plugin on in **Settings → Community plugins**.

## Block options

All options are optional. An empty block maps every character in the vault.

````
```relationmap
title: The Bennet circle
from: Characters, #npc
where: type = npc
height: 520
layout:
  Characters/Elizabeth Bennet: -67 -105
```
````

| Option | Meaning |
| --- | --- |
| `title` | Map title. Defaults to the note name. |
| `from` | Only characters in these folders or with these tags, comma separated. |
| `where` | Only characters whose property equals this value. |
| `height` | Height in pixels, 240 to 2000. Default 480. |
| `layout` | Written by the plugin when you drag someone. Delete it to start over. |

## What it reads

**Who is a character.** Without `from` or `where`, any note that matches one of these:

- `type` is `character`, `npc`, `person` or `pc`
- it lives in a folder called `Characters`, `NPCs` or `People` (change this in settings)
- it has the tag `#character`, `#npc` or `#person`
- it has one of the Relations plugin properties (`ally`, `enemy`, `family`, `friend`, `rival`, `spouse`, `lover`, `mentor`, `parent`)

**Relationships.** Any property whose value names another character draws a line. The property name is the relationship.

```yaml
---
parent: ["[[Mr Bennet]]", "[[Mrs Bennet]]"]   # links, like the Relations plugin
allies: [Isolde Wren, Tamsin]                   # plain names or aliases also work
friends: Quill, Brannoc Vale                    # comma separated
relations:                                      # or a list of objects
  - { target: "[[Mordred]]", relation: enemy }
---
```

Direction: a line goes from the person in the value to the note that has the property, and reads "source is the target's *label*". `parent: [[Mr Bennet]]` in Elizabeth's note draws Mr Bennet → Elizabeth, "Mr Bennet is Elizabeth's parent". `ally`, `enemy`, `family`, `friend`, `rival`, `spouse`, `lover` and `sibling` are two-way and drawn once.

**Groups.** `faction`, `affiliation`, `group`, `house` and `organization` put people in a shaded group instead of drawing a line.

**Name, subtitle, portrait.** The name is `name` or the file name. The subtitle is `role`, `occupation` or `title`. The portrait is the first of `npcimage`, `image`, `portrait`, `avatar`, `profileImagePath`, `cover`, `banner`, then the first image embedded in the note, then initials.

![The map next to Elizabeth Bennet's note: each property becomes a line or a group](docs/screenshots/properties.png)

## Using the map

- Click a person to open their note. Ctrl or Cmd click opens it in a new tab.
- Drag a person to move them. Drag empty space to pan.
- Scrolling scrolls the note. Ctrl or Cmd with the wheel, or a pinch, zooms the map. The toolbar button fits the whole map back in view.
- Renaming or moving a character note keeps its position. Deleting one removes it from the map.

Positions are saved in the `layout` lines of the block, 1.5 seconds after you let go. They are not kept in plugin data, so they travel with the note through Sync, git and copy and paste. Saving makes Obsidian render the block again; the plugin hands the same map to the new block, so the map does not flicker and your zoom and pan stay where they were.

## Open in relationmap.io

The toolbar button, or the command **RelationMap: Open this note's map in the web editor**, opens the map in the relationmap.io editor in your browser, where you can keep working on it and export it. The map travels inside the link itself, compressed after `#data=`. Portraits from your vault go along as small images unless the link would get too large.

## Privacy and network use

- The plugin makes no network requests of its own. It has no telemetry, no ads, no account and no payments, and it reads nothing outside your vault.
- **Open in relationmap.io** runs only when you click it. It hands a link to your browser and nothing else. Browsers do not send the part after `#` to any server, so the map itself is not uploaded by opening the link. The link carries `utm_source=obsidian-plugin`, `utm_medium=plugin`, `utm_campaign=open-in-web` and `utm_content` set to the plugin version, so relationmap.io can count visits that came from the plugin, and the map is labelled `relationmap-obsidian@<version>`. What the website does after that is covered by the [relationmap.io privacy policy](https://relationmap.io/privacy).
- **Load portraits from web addresses** is off by default. Portraits written as `https://` addresses then show initials. If you turn it on, Obsidian loads those images straight from the addresses you wrote, so those servers see the request.

## Settings

- **Character folders**: folders whose notes count as characters.
- **Group properties**: properties that put a character in a group instead of drawing a line.
- **Portrait properties**: properties checked for a portrait, in order.
- **Load portraits from web addresses**: see above.

## Examples

`example-vaults/` has two small vaults. Open either folder as a vault, install the plugin there, and open the map note.

- `pride-and-prejudice`: 13 characters from Jane Austen's novel (public domain), written in the Relations plugin style with links. 21 relationships, 3 groups, 3 portraits.
- `the-salt-road`: a made-up campaign that writes plain names instead of links, with an alias, a name that has no note, and a second block limited to `where: type = npc`. 10 characters and 13 relationships; the NPC block shows 6 and 4.

![The Salt Road example in the dark theme](docs/screenshots/the-salt-road-dark.png)

## Roadmap

This first version is a renderer: it draws and arranges what your notes already say. The plan is to grow it into an editor, so you can add and change characters and relationships right on the map.

## Development

```sh
npm install
npm run build     # checks vendor/, type checks, bundles main.js
npm test          # node --test on the reader and block parser
npm run lint
```

The map canvas is the relationmap.io editor's own module, copied into `vendor/relationmap/`. Do not edit those files by hand. `scripts/sync-canvas.mjs` copies them from the relationmap.io website source (maintainers only, set `RELATIONMAP_REPOSITORY` to a checkout) and applies the small patches listed in `vendor/relationmap/SOURCE.json`. That file also records the source commit and a hash of each file, and the build fails if they differ. `avatar-style.js` is swapped at build time for `src/shims/avatar-style.ts` because the original loads code from a CDN.

## License

Source available, not open source. The [PolyForm Shield License 1.0.0](LICENSE) lets you use, change and share this code for any purpose except providing a product that competes with it. Using the plugin for your own stories, campaigns or paid work is fine. The canvas code in `vendor/relationmap/` comes from relationmap.io and is published here under the same license.

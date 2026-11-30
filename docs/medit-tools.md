# medit-mcp 0.4.0 — MCP 工具能力清单（功能全面性证据）

**工具总数：95**（`medit.mcp_server.STRUMENTI` 注册表长度 = 95，与本文件统计一致）

| 项 | 值 |
|---|---|
| 包 | `medit-mcp` 0.4.0（PyPI sdist/wheel 0.4.0） |
| 源码 | `backend/medit/mcp_server.py`（1259 行，装饰器 `@_strumento()`） |
| MCP 传输 | stdio（`mcp.run(transport="stdio")`，`main()` 无参数） |
| 工具注册 | `_strumento()` → `mcp.tool(..., structured_output=False)`，并写入模块级字典 `STRUMENTI` |
| DSH 接入方式 | MCP 连接后全部工具以 `mcp__medit__<tool>` 暴露给 Agent |

> 说明：下表中的「参数」列由源码函数签名的类型注解与默认值逐字还原；「说明」列为源码 docstring 原文（逐字保留，`<br>` 仅用于在表格中换行）。行号指向 `backend/medit/mcp_server.py`。

> **计数核对通过：** 源码共 95 个工具，本文件下方 10 个分类合计 95 个，无遗漏、无重复。

## 1. 工程与歌曲（13 个工具）

歌曲生命周期与版本管理：创建/打开/保存工程、修改歌曲参数、撤销重做，以及命名快照、版本对比和批量原子编辑。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `project_create` | `path: str \| None = None`<br>`name: str = 'untitled'`<br>`bpm: float = 120`<br>`key: str = 'C'`<br>`mode: str = 'major'`<br>`time_sig: list[int] \| None = None`<br>`from_audio: str \| None = None` | Create a song. key: C, F#, Bb...; mode: major, minor, dorian, mixolydian, phrygian, lydian,<br>harmonic_minor, pentatonic_minor, blues... (or key="A minor"). time_sig [4,4] default.<br>from_audio=<file> starts from an audio file (a beat, a demo): it goes on an audio track and the<br>song takes its detected BPM. path=<file.json> saves it (autosave after every edit). | `mcp_server.py:315` |
| `project_open` | `path: str` | Open a song (.json), or start one from an audio file (.wav .mp3 .flac...) or a MIDI file (.mid). | `mcp_server.py:330` |
| `project_info` | `detail: str = 'normal'`<br>`project: str \| None = None` | The song: tempo, key, sections (with lyrics), tracks with instrument, volume, effects, sends and<br>clips. detail: brief \| normal \| full (full adds every note and parameter). | `mcp_server.py:341` |
| `project_save` | `path: str \| None = None`<br>`project: str \| None = None` | Save the song (.json). path= saves to a new file (save as). | `mcp_server.py:348` |
| `set_song` | `name: str \| None = None`<br>`bpm: float \| None = None`<br>`key: str \| None = None`<br>`mode: str \| None = None`<br>`time_sig: list[int] \| None = None`<br>`swing: float \| None = None`<br>`loop: list[float] \| None = None`<br>`clear_loop: bool = False`<br>`project: str \| None = None` | Song settings: name, bpm (notes stay on the grid), key + mode (only the label used by the<br>theory tools: to move the notes use transpose), time_sig, swing 0-1 (delays off-beat 16ths of all<br>MIDI), loop=[first_bar, last_bar] for playback. | `mcp_server.py:355` |
| `undo` | `project: str \| None = None` | Undo the last edit. | `mcp_server.py:365` |
| `redo` | `project: str \| None = None` | Redo the last undone edit. | `mcp_server.py:371` |
| `snapshot` | `name: str`<br>`note: str = ''`<br>`project: str \| None = None` | Save a named version of the song without changing it: before trying another direction. | `mcp_server.py:1167` |
| `snapshots` | `project: str \| None = None` | Saved versions, newest first. | `mcp_server.py:1173` |
| `restore_snapshot` | `name: str`<br>`project: str \| None = None` | Bring the song back to a saved version (undo reverts it). | `mcp_server.py:1179` |
| `delete_snapshot` | `name: str`<br>`project: str \| None = None` | Delete a saved version. | `mcp_server.py:1185` |
| `compare_versions` | `a: str`<br>`b: str \| None = None`<br>`project: str \| None = None` | What changes between two versions (b omitted = the current song): tempo/key, tracks added,<br>removed, changed (with note counts), sections, loudness. | `mcp_server.py:1191` |
| `batch` | `ops: list[dict]`<br>`look: bool = False`<br>`project: str \| None = None` | Many edits in ONE call and ONE undo step, all or nothing:<br>[{"tool": "add_chords", "args": {...}}, {"tool": "set_track", "args": {...}}, ...].<br>look=true also returns the arrangement image. | `mcp_server.py:1106` |

## 2. 轨道与乐器（9 个工具）

工程内的轨道编排与音色管理：增删改轨道、混音器参数，以及内置/用户音色的查询、设置与保存。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `add_track` | `kind: str = 'midi'`<br>`name: str \| None = None`<br>`sound: str \| None = None`<br>`instrument: str \| None = None`<br>`params: dict \| None = None`<br>`volume_db: float = 0.0`<br>`pan: float = 0.0`<br>`role: str = ''`<br>`index: int \| None = None`<br>`project: str \| None = None` | New track. kind: midi (plays notes with an instrument), audio (audio files), bus (effect return,<br>fed by set_send). sound = a preset from list_sounds (e.g. "electric piano", "808", "trap kit"), or<br>instrument = synth \| fm \| pluck \| drums \| sampler with params. role (drums, bass, chords, pad, lead,<br>vocal, arp, fx) helps balance_mix and review. | `mcp_server.py:382` |
| `set_track` | `track: str`<br>`name: str \| None = None`<br>`volume_db: float \| None = None`<br>`pan: float \| None = None`<br>`mute: bool \| None = None`<br>`solo: bool \| None = None`<br>`color: str \| None = None`<br>`role: str \| None = None`<br>`project: str \| None = None` | Mixer settings of a track: volume_db (-96..+24), pan (-1 left .. 1 right), mute, solo, name, color, role. | `mcp_server.py:393` |
| `remove_track` | `track: str`<br>`project: str \| None = None` | Delete a track and its clips. | `mcp_server.py:401` |
| `duplicate_track` | `track: str`<br>`name: str \| None = None`<br>`project: str \| None = None` | Copy a track with clips, instrument and effects (to layer a sound or try a variation). | `mcp_server.py:407` |
| `move_track` | `track: str`<br>`index: int`<br>`project: str \| None = None` | Reorder: index 0 = top. | `mcp_server.py:413` |
| `list_sounds` | `category: str \| None = None` | Built-in and saved sounds (instrument presets) by category: keys, pad, lead, pluck, guitar, bass, drums. | `mcp_server.py:419` |
| `instrument_params` | `type: str = 'synth'` | Parameters of an instrument type (synth, fm, pluck, drums, sampler) with defaults and meaning,<br>to shape a sound with set_instrument(params=...). | `mcp_server.py:428` |
| `set_instrument` | `track: str`<br>`sound: str \| None = None`<br>`type: str \| None = None`<br>`params: dict \| None = None`<br>`project: str \| None = None` | Change the sound of a MIDI track: sound = preset name (replaces it), or params = some parameters to<br>tweak the current one (merged: e.g. {"cutoff": 900, "release": 0.6}). See instrument_params. | `mcp_server.py:437` |
| `save_sound` | `name: str`<br>`track: str`<br>`desc: str = ''`<br>`project: str \| None = None` | Save the instrument of a track as a sound of the user, usable in every song (list_sounds). | `mcp_server.py:445` |

## 3. 音频片段与音符（18 个工具）

片段级与音符级编辑：MIDI/音频片段的增删改切分复制、小节级操作，以及音符的增删改、转调、量化、人性化与音阶校正。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `add_clip` | `track: str`<br>`bar: float = 1`<br>`bars: float \| None = None`<br>`name: str \| None = None`<br>`notes: list \| None = None`<br>`melody: str \| None = None`<br>`loop_bars: float = 0`<br>`project: str \| None = None` | A MIDI clip on a track at bar, bars long (default: as long as its notes). notes: [{"pitch": "C4",<br>"start": 0, "length": 1, "velocity": 100}] or ["C4", 0, 1, 100] (start/length in beats from the clip<br>start). melody: text notation (see add_melody). loop_bars repeats the first N bars to fill the clip. | `mcp_server.py:470` |
| `add_audio` | `path: str \| None = None`<br>`asset: str \| None = None`<br>`track: str \| None = None`<br>`bar: float = 1`<br>`bars: float \| None = None`<br>`name: str \| None = None`<br>`offset: float = 0.0`<br>`adopt_tempo: bool = False`<br>`project: str \| None = None` | Put an audio file (wav, mp3, flac, ogg, aiff; m4a/video with ffmpeg) on an audio track (new if<br>track is omitted) at bar. BPM and key are detected. offset = seconds to skip in the file; bars trims<br>it. adopt_tempo=true sets the song BPM (and key if empty) to the file's: to build on top of a beat. | `mcp_server.py:480` |
| `set_clip` | `clip: str`<br>`name: str \| None = None`<br>`bar: float \| None = None`<br>`bars: float \| None = None`<br>`track: str \| None = None`<br>`offset: float \| None = None`<br>`gain_db: float \| None = None`<br>`fade_in: float \| None = None`<br>`fade_out: float \| None = None`<br>`loop_bars: float \| None = None`<br>`transpose: int \| None = None`<br>`muted: bool \| None = None`<br>`project: str \| None = None` | Move (bar, track), resize (bars), trim audio (offset seconds), gain_db, fades (in beats),<br>loop_bars (0 = no loop), transpose in semitones (audio: changes pitch and speed), mute a clip. | `mcp_server.py:491` |
| `split_clip` | `clip: str`<br>`at_bar: float`<br>`project: str \| None = None` | Cut a clip in two at a bar (e.g. 5 or 5.5). | `mcp_server.py:502` |
| `duplicate_clip` | `clip: str`<br>`times: int = 1`<br>`bar: float \| None = None`<br>`project: str \| None = None` | Copies of a clip one after the other (or at bar). | `mcp_server.py:508` |
| `remove_clip` | `clip: str`<br>`project: str \| None = None` | Delete a clip. | `mcp_server.py:514` |
| `copy_bars` | `from_bar: float`<br>`bars: float`<br>`to_bar: float`<br>`tracks: list[str] \| None = None`<br>`sections: bool = True`<br>`project: str \| None = None` | Copy everything in bars [from_bar, from_bar+bars) to to_bar (all tracks, or only tracks): to repeat a<br>whole verse or chorus. Section markers are copied too unless sections=false. | `mcp_server.py:520` |
| `insert_bars` | `at_bar: float`<br>`bars: float`<br>`project: str \| None = None` | Open empty bars at at_bar: everything after moves right (clips across are split). | `mcp_server.py:528` |
| `delete_bars` | `at_bar: float`<br>`bars: float`<br>`project: str \| None = None` | Remove bars (and what is in them) and close the gap. | `mcp_server.py:534` |
| `get_notes` | `clip: str`<br>`project: str \| None = None` | All notes of a MIDI clip as [pitch, start_beat, length_beats, velocity], sorted by time. The<br>position in this list is the index used by remove_notes / edit_notes. | `mcp_server.py:545` |
| `add_notes` | `clip: str`<br>`notes: list \| None = None`<br>`melody: str \| None = None`<br>`at: float = 0.0`<br>`project: str \| None = None` | Add notes to a MIDI clip: notes as in add_clip, or melody text starting at beat ``at``. | `mcp_server.py:552` |
| `set_notes` | `clip: str`<br>`notes: list`<br>`extend: bool = True`<br>`project: str \| None = None` | Replace all the notes of a clip (extend=true lengthens the clip if notes run past its end). | `mcp_server.py:559` |
| `remove_notes` | `clip: str`<br>`pitch: Any = None`<br>`start: float \| None = None`<br>`end: float \| None = None`<br>`indices: list[int] \| None = None`<br>`all: bool = False`<br>`project: str \| None = None` | Remove notes by pitch (one or a list), by beat range [start, end), by index (get_notes), or all. | `mcp_server.py:565` |
| `edit_notes` | `clip: str`<br>`transpose: int = 0`<br>`shift: float = 0.0`<br>`velocity: int \| None = None`<br>`velocity_scale: float = 1.0`<br>`length_scale: float = 1.0`<br>`length: float \| None = None`<br>`pitch: Any = None`<br>`start: float \| None = None`<br>`end: float \| None = None`<br>`indices: list[int] \| None = None`<br>`legato: bool = False`<br>`project: str \| None = None` | Change the selected notes (all, or filtered by pitch / beat range / indices): transpose semitones,<br>shift beats, set or scale velocity, set or scale length, legato (each note lasts until the next). | `mcp_server.py:572` |
| `transpose` | `target: str`<br>`semitones: int`<br>`project: str \| None = None` | Transpose a clip, or every clip of a track, by semitones (12 = one octave). | `mcp_server.py:583` |
| `quantize` | `clip: str`<br>`grid: float = 0.25`<br>`strength: float = 1.0`<br>`swing: float = 0.0`<br>`lengths: bool = False`<br>`project: str \| None = None` | Snap notes to a grid in beats (0.25 = 16ths, 0.5 = 8ths, 0.333 = triplets). strength < 1 keeps some<br>feel; swing 0-1 delays the off-beats of the grid; lengths=true snaps durations too. | `mcp_server.py:589` |
| `humanize` | `clip: str`<br>`timing: float = 0.015`<br>`velocity: float = 8`<br>`seed: int = 0`<br>`project: str \| None = None` | Small random timing (beats) and velocity changes so a part sounds played, not programmed. | `mcp_server.py:597` |
| `fit_to_scale` | `target: str`<br>`key: str \| None = None`<br>`mode: str \| None = None`<br>`project: str \| None = None` | Move the notes of a clip (or a whole track) that are outside the song's scale (or key/mode) to the<br>nearest scale note. | `mcp_server.py:603` |

## 4. 编曲与作曲（10 个工具）

音乐生成辅助：乐理参考、和弦/贝斯/琶音/旋律/鼓型生成，以及整曲结构与段落（含歌词）的布局。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `music_reference` | `key: str \| None = None`<br>`mode: str \| None = None`<br>`mood: str = ''`<br>`project: str \| None = None` | Music theory at hand: the scale and diatonic chords of the key (the song's if omitted), proven<br>progressions for a mood/genre (roman numerals, usable directly in add_chords), and the styles<br>accepted by add_chords, add_bassline, add_arpeggio and add_drums. | `mcp_server.py:615` |
| `add_chords` | `progression: str`<br>`track: str \| None = None`<br>`bar: float = 1`<br>`style: str = 'block'`<br>`octave: int = 4`<br>`bars: float \| None = None`<br>`beats_per_chord: float \| None = None`<br>`velocity: int = 90`<br>`spread: bool = False`<br>`sound: str \| None = None`<br>`name: str \| None = None`<br>`project: str \| None = None` | Chords from a progression: "Am F C G" (one per bar), "Am:2 F:2" (beats), "\| Am \| F \| C G \|",<br>roman numerals in the song key "vi IV I V" / "ii7 V7 Imaj7" / "i bVI bIII bVII". Voice-led like a<br>keyboard player. style: block, pad, half, quarter, eighths, offbeat, syncopated, ballad, strum, stabs.<br>bars repeats the progression to fill them. track omitted = a new "Chords" track (sound = preset). | `mcp_server.py:636` |
| `add_bassline` | `progression: str`<br>`track: str \| None = None`<br>`bar: float = 1`<br>`style: str = 'root'`<br>`octave: int = 2`<br>`bars: float \| None = None`<br>`beats_per_chord: float \| None = None`<br>`velocity: int = 100`<br>`sound: str \| None = None`<br>`name: str \| None = None`<br>`project: str \| None = None` | A bass line following the chord roots. style: root, pulse, quarter, octave, walking, syncopated, 808,<br>offbeat, arp. track omitted = a new "Bass" track. | `mcp_server.py:649` |
| `add_arpeggio` | `progression: str`<br>`track: str \| None = None`<br>`bar: float = 1`<br>`pattern: str = 'up'`<br>`rate: float = 0.25`<br>`octaves: int = 1`<br>`octave: int = 4`<br>`bars: float \| None = None`<br>`beats_per_chord: float \| None = None`<br>`velocity: int = 85`<br>`gate: float = 0.8`<br>`sound: str \| None = None`<br>`name: str \| None = None`<br>`project: str \| None = None` | Arpeggiate the chords. pattern: up, down, updown, random, chord_tones_octave, alberti; rate in beats<br>(0.25 = 16ths); gate = note length fraction. track omitted = a new "Arp" track. | `mcp_server.py:659` |
| `add_melody` | `melody: str`<br>`track: str \| None = None`<br>`bar: float = 1`<br>`sound: str \| None = None`<br>`name: str \| None = None`<br>`bars: float \| None = None`<br>`project: str \| None = None` | A melody in text: "E5:1 D5:0.5 C5:0.5 A4:2 r:1 ..." = note:beats, r = rest, [C4 E4 G4]:2 = chord,<br>! accent, ? soft, ~ tie to the next equal note. Durations carry over when omitted. track omitted = a<br>new "Lead" track. | `mcp_server.py:670` |
| `add_drums` | `genre: str = 'pop'`<br>`track: str \| None = None`<br>`bar: float = 1`<br>`bars: float = 4`<br>`intensity: str = 'normal'`<br>`fill_every: int = 0`<br>`swing: float \| None = None`<br>`humanize: float = 0.2`<br>`crash: bool \| None = None`<br>`velocity: int = 105`<br>`sound: str \| None = None`<br>`name: str \| None = None`<br>`loop: bool = False`<br>`seed: int = 0`<br>`project: str \| None = None` | A drum pattern: pop, rock, house, techno, trap, hiphop, lofi, reggaeton, dnb, funk, disco, afrobeats,<br>ballad, halftime. intensity sparse \| normal \| busy; fill_every=4 puts a fill at the end of every 4th<br>bar; crash on the first beat; swing (default per genre). track omitted = a new "Drums" track with a<br>kit suited to the genre. GM notes: kick 36, snare 38, clap 39, closed hat 42, open hat 46, crash 49. | `mcp_server.py:679` |
| `structure` | `sections: list[dict]`<br>`start_bar: float = 1`<br>`replace: bool = True`<br>`project: str \| None = None` | Lay out the whole song form at once: [{"name": "intro", "bars": 4}, {"name": "verse", "bars": 8,<br>"lyrics": "..."}, {"name": "chorus", "bars": 8}, ...], back to back from start_bar. | `mcp_server.py:697` |
| `add_section` | `name: str`<br>`bar: float`<br>`bars: float`<br>`lyrics: str = ''`<br>`project: str \| None = None` | A section marker (intro, verse, pre-chorus, chorus, bridge, drop, outro...) with optional lyrics. | `mcp_server.py:704` |
| `set_section` | `section: str`<br>`name: str \| None = None`<br>`bar: float \| None = None`<br>`bars: float \| None = None`<br>`lyrics: str \| None = None`<br>`project: str \| None = None` | Rename, move, resize a section or write its lyrics (one line per phrase). | `mcp_server.py:710` |
| `remove_section` | `section: str`<br>`project: str \| None = None` | Delete a section marker (the clips stay). | `mcp_server.py:717` |

## 5. 效果、总线与混音（14 个工具）

效果器与总线体系：效果查询/插入/参数更新/移除/排序、预设链、效果总线与发送、自动化曲线以及主控电平。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `list_effects` | `name: str \| None = None` | Effects with their parameters (ranges, defaults) and which ones can be automated. | `mcp_server.py:728` |
| `add_effect` | `target: str`<br>`type: str`<br>`params: dict \| None = None`<br>`index: int \| None = None`<br>`project: str \| None = None` | Insert an effect on a track (or target="master") at the end of its chain (or at index). Chain order<br>matters: eq -> compressor -> saturation -> modulation -> delay/reverb. type: see list_effects. | `mcp_server.py:740` |
| `update_effect` | `target: str`<br>`index: int`<br>`params: dict \| None = None`<br>`enabled: bool \| None = None`<br>`project: str \| None = None` | Change parameters of an effect (merged) or switch it on/off (enabled). | `mcp_server.py:748` |
| `remove_effect` | `target: str`<br>`index: int`<br>`project: str \| None = None` | Remove an effect from a chain. | `mcp_server.py:755` |
| `move_effect` | `target: str`<br>`index: int`<br>`to: int`<br>`project: str \| None = None` | Reorder a chain. | `mcp_server.py:761` |
| `list_chains` | （无参数） | Ready effect chains (vocal, bass, drum bus, pad space, lofi, radio, slapback, reverb/delay buses,<br>master streaming, master loud) and the user's own. | `mcp_server.py:767` |
| `apply_chain` | `target: str`<br>`name: str`<br>`replace: bool = False`<br>`project: str \| None = None` | Append a ready chain to a track or the master (replace=true clears the chain first). | `mcp_server.py:774` |
| `save_chain` | `name: str`<br>`target: str`<br>`desc: str = ''`<br>`project: str \| None = None` | Save the effect chain of a track (or master) as a chain of the user, usable in every song. | `mcp_server.py:780` |
| `delete_preset` | `name: str` | Delete a sound or chain the user saved. | `mcp_server.py:786` |
| `add_bus` | `name: str = 'Reverb'`<br>`chain: str \| None = 'big reverb bus'`<br>`volume_db: float = 0.0`<br>`project: str \| None = None` | An effect return bus with a ready chain (big reverb bus, plate bus, delay bus, or none). Feed it with<br>set_send from the tracks: one reverb shared by everything sounds like one room. | `mcp_server.py:451` |
| `set_send` | `track: str`<br>`bus: str`<br>`level_db: float = -12.0`<br>`remove: bool = False`<br>`project: str \| None = None` | Send a track (post-fader) to a bus at level_db (-30 subtle .. -6 a lot). remove=true stops it. | `mcp_server.py:459` |
| `set_automation` | `track: str`<br>`target: str`<br>`points: list`<br>`project: str \| None = None` | An automation curve: points [[bar, value], ...], linear in between. target: volume (dB), pan<br>(-1..1), or fx.<index>.<param> for an automatable effect parameter (e.g. fx.0.cutoff for a filter<br>sweep, fx.2.mix for more reverb in the chorus). Replaces the curve of that target. | `mcp_server.py:795` |
| `clear_automation` | `track: str`<br>`target: str \| None = None`<br>`project: str \| None = None` | Remove the automation of a target (or all of the track). | `mcp_server.py:803` |
| `set_master` | `volume_db: float \| None = None`<br>`project: str \| None = None` | Master volume (the master effects are edited with add_effect target="master"). | `mcp_server.py:809` |

## 6. 分析与预览（6 个工具）

质量检查与听感评估：可视化总览、混音与音频文件测量、歌曲体检、增益分级与自动母带。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `preview` | `view: str = 'arrangement'`<br>`clip: str \| None = None`<br>`track: str \| None = None`<br>`bars: list[float] \| None = None`<br>`width: int = 1400`<br>`project: str \| None = None` | LOOK at the song. view: arrangement (tracks x bars, sections, clips with mini notes/waveforms),<br>piano_roll (notes of clip= or track=, scale rows highlighted), mix (master waveform + spectrogram).<br>bars=[first, last] zooms. | `mcp_server.py:820` |
| `analyze_mix` | `track: str \| None = None`<br>`start_bar: float \| None = None`<br>`end_bar: float \| None = None`<br>`project: str \| None = None` | MEASURE the mix (or one track, post-fader): integrated LUFS, true peak, peak, RMS, crest, loudness<br>range, energy per band (sub, bass, low_mid, mid, high_mid, air in dB vs total), stereo correlation. | `mcp_server.py:849` |
| `analyze_audio` | `path: str \| None = None`<br>`asset: str \| None = None`<br>`project: str \| None = None` | BPM, key and loudness of an audio file (or an asset of the song): to match a sample or a beat. | `mcp_server.py:857` |
| `review_song` | `target_lufs: float = -14.0`<br>`project: str \| None = None` | CHECK before saying done: empty or overlapping clips, notes out of key, bass too high, clipping,<br>loudness far from target, muddy/harsh/thin/boomy balance, phase problems, tracks too hot, empty<br>sections, missing files. Each warning names the tool that fixes it. | `mcp_server.py:880` |
| `balance_mix` | `target_lufs: float = -20.0`<br>`project: str \| None = None` | Gain staging: set each track volume to a typical loudness for its role (drums loudest, pads<br>lowest). A starting point; then adjust by taste. | `mcp_server.py:889` |
| `auto_master` | `target_lufs: float = -14.0`<br>`style: str = 'streaming'`<br>`ceiling_db: float = -1.0`<br>`project: str \| None = None` | Master the song to a loudness: adds the master chain if there is no limiter (style streaming or<br>loud) and finds the limiter gain by measuring. -14 LUFS streaming, -9 club; ceiling -1 dBTP. | `mcp_server.py:896` |

## 7. AI 与生成（12 个工具）

外部 AI 能力接入：可用 AI 服务与模型查询、ComfyUI/Applio 配置、整曲与音效生成、人声分离、音频转 MIDI 与声线转换。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `ai_status` | （无参数） | What AI is available HERE: song generation (ComfyUI ACE-Step or a cloud service), sound/loop<br>generation (Stable Audio or cloud), stem separation (Demucs), the user's voice models (Applio),<br>audio-to-MIDI (always). Each missing piece says exactly what to install or download. | `mcp_server.py:909` |
| `ai_services` | `service: str \| None = None`<br>`model: str \| None = None`<br>`default: bool \| None = None` | Online music services (ElevenLabs Music, Replicate) and which is the default for backend="auto".<br>API keys are NOT set here: the user adds them in the editor (AI services) or with<br>`medit key <service> <key>`; they stay on their computer. model = Replicate model (owner/name). | `mcp_server.py:917` |
| `comfy_settings` | `url: str \| None = None`<br>`song_checkpoint: str \| None = None`<br>`audio_checkpoint: str \| None = None` | ComfyUI address and which checkpoints to use for songs (ACE-Step) and sounds (Stable Audio).<br>Empty string = back to automatic. | `mcp_server.py:930` |
| `voice_models` | `applio_path: str \| None = None` | The user's voice models in Applio (RVC), for convert_voice. applio_path tells medit where Applio is. | `mcp_server.py:939` |
| `generate_song` | `prompt: str`<br>`lyrics: str \| None = None`<br>`seconds: float \| None = None`<br>`bar: float = 1`<br>`instrumental: bool = False`<br>`backend: str = 'auto'`<br>`seed: int = -1`<br>`language: str = 'en'`<br>`name: str \| None = None`<br>`track: str \| None = None`<br>`project: str \| None = None` | Generate a whole song as audio (with sung vocals) on a new audio track. prompt = style tags: genre,<br>    mood, instruments, voice ("melancholic indie pop, female breathy vocal, acoustic guitar, 90 BPM").<br>    lyrics with section tags "[Verse]<br>...<br><br>[Chorus]<br>..."; omitted = the lyrics of the song's sections.<br>    seconds omitted = the length of the song form. Tempo and key come from the song. backend: auto,<br>    comfyui (local ACE-Step 1.5), elevenlabs. Takes minutes on a small GPU. | `mcp_server.py:950` |
| `generate_audio` | `prompt: str`<br>`bars: float \| None = None`<br>`seconds: float \| None = None`<br>`bar: float = 1`<br>`track: str \| None = None`<br>`backend: str = 'auto'`<br>`seed: int = -1`<br>`name: str \| None = None`<br>`project: str \| None = None` | Generate a sound from a description onto an audio track: a drum loop, a texture, an instrument<br>phrase, a riser, an effect. bars = exact length in bars at the song tempo (the tempo goes in the<br>prompt). backend: auto, comfyui (Stable Audio Open, up to 47 s), elevenlabs, replicate. | `mcp_server.py:963` |
| `separate_stems` | `clip: str`<br>`engine: str = 'auto'`<br>`model: str \| None = None`<br>`two_stems: bool = False`<br>`project: str \| None = None` | Split an audio clip into stems, one new track each at the same position; the original is muted, not<br>deleted. engine uvr = Ultimate Vocal Remover models (the user's UVR models: vocals/instrumental with<br>MDX-Net or Roformer, noise or reverb removal with VR models; see stem_models), demucs = vocals, drums,<br>bass, other (two_stems=true: vocals + instrumental). auto prefers UVR. | `mcp_server.py:973` |
| `stem_models` | （无参数） | Stem separators available and the Ultimate Vocal Remover models on disk (name, architecture, use:<br>vocals/instrumental, noise removal, reverb removal...). A model not on disk can still be named: it is<br>downloaded on first use. | `mcp_server.py:983` |
| `audio_to_midi` | `clip: str`<br>`mode: str = 'melody'`<br>`sound: str \| None = None`<br>`grid: float = 0.25`<br>`name: str \| None = None`<br>`project: str \| None = None` | Turn an audio clip into MIDI notes on a new track: mode melody (one line at a time: singing,<br>humming, whistling, a bass, a solo; separate_stems first for a full mix) or drums (beatbox -><br>kick/snare/hat). grid quantizes in beats (0 = off). Then edit the notes or change the sound. | `mcp_server.py:995` |
| `convert_voice` | `clip: str`<br>`model: str`<br>`pitch: int = 0`<br>`f0_method: str = 'rmvpe'`<br>`index_rate: float = 0.5`<br>`protect: float = 0.33`<br>`autotune: bool = False`<br>`autotune_strength: float = 1.0`<br>`clean: bool = False`<br>`clean_strength: float = 0.7`<br>`split_audio: bool = False`<br>`formant_shift: float = 0.0`<br>`volume_envelope: float = 1.0`<br>`embedder: str = 'contentvec'`<br>`project: str \| None = None` | Re-sing a vocal clip with one of the user's voice models (Applio RVC, see voice_models): e.g. turn<br>a generated vocal into the user's own voice. Works best on an isolated vocal (separate_stems first).<br>pitch in semitones (-12 female -> male, +12 male -> female). Applio options: f0_method (rmvpe default,<br>crepe smoother), index_rate (0-1, more = closer to the model's accent), protect (consonants/breaths),<br>autotune (+strength), clean (noise reduction), split_audio (long files), formant_shift in semitones<br>(timbre younger/older without changing notes), volume_envelope, embedder. New track; original muted. | `mcp_server.py:1004` |
| `voice_cover` | `clip: str`<br>`model: str`<br>`pitch: int = 0`<br>`uvr_model: str \| None = None`<br>`engine: str = 'auto'`<br>`f0_method: str = 'rmvpe'`<br>`index_rate: float = 0.5`<br>`protect: float = 0.33`<br>`autotune: bool = False`<br>`clean: bool = False`<br>`formant_shift: float = 0.0`<br>`project: str \| None = None` | A song sung with the user's voice, in one step: separate vocals and instrumental (UVR or Demucs), re-sing<br>the vocal with an Applio model, keep it on the instrumental. Every intermediate track stays (original,<br>stems, new voice) so each step can be changed; two undo steps. | `mcp_server.py:1020` |
| `applio_ui` | `action: str = 'status'` | Applio's own interface (training new voice models, TTS, everything) started by medit and shown inside<br>the editor. action: start \| stop \| status. Starting takes 20-60 s. | `mcp_server.py:1033` |

## 8. 导入导出（5 个工具）

文件交换：导出音频/分轨/MIDI，以及 MIDI 与音频素材的导入。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `export_audio` | `path: str`<br>`start_bar: float \| None = None`<br>`end_bar: float \| None = None`<br>`bit_depth: int = 24`<br>`quality: float = 0.9`<br>`sample_rate: int \| None = None`<br>`project: str \| None = None` | Write the song to an audio file (.wav .flac .mp3 .ogg .aiff .m4a). ONLY when the user asks.<br>start_bar/end_bar export a part. | `mcp_server.py:1059` |
| `export_stems` | `folder: str`<br>`format: str = 'wav'`<br>`bit_depth: int = 24`<br>`project: str \| None = None` | One audio file per track (post-fader, no master), all the same length. ONLY when the user asks. | `mcp_server.py:1070` |
| `export_midi` | `path: str`<br>`tracks: list[str] \| None = None`<br>`project: str \| None = None` | Write the MIDI tracks to a standard .mid file. ONLY when the user asks. | `mcp_server.py:1079` |
| `import_midi` | `path: str`<br>`bar: float = 1`<br>`adopt_tempo: bool = False`<br>`project: str \| None = None` | Import a .mid file: one track per instrument (channel 10 = drums), built-in sounds chosen from the<br>General MIDI program. adopt_tempo=true takes its BPM and time signature. | `mcp_server.py:1088` |
| `import_audio` | `path: str`<br>`project: str \| None = None` | Add an audio file to the song's files without placing it (BPM/key measured). Place it with add_audio(asset=). | `mcp_server.py:1095` |

## 9. 编辑器界面（2 个工具）

Web 编辑器（DAW）的启动与关闭，让 MCP 与网页端共享同一首内存中的歌曲。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `open_ui` | `port: int = 8780`<br>`project: str \| None = None` | Open the web editor on THIS song (same in-memory song, live updates, with play). | `mcp_server.py:1138` |
| `close_ui` | （无参数） | Stop the web editor started with open_ui. | `mcp_server.py:1148` |

## 10. 协作、记忆与元信息（6 个工具）

与用户/编辑器的协作通道与长期记忆：带选项的提问、跨歌曲记忆的写入/删除/读取、问题反馈与环境信息。

| 工具名 | 参数 | 说明（docstring 原文） | 源码 |
|---|---|---|---|
| `ask_user` | `domande: list[dict]` | Ask the user 1-4 questions with clickable options, in the editor, and wait for the answer.<br>Each: {"domanda": "...", "titolo": "short", "opzioni": [{"etichetta": "...", "descrizione":<br>"..."}, ...], "multipla": false}. 2-6 options, recommended first; the user can always type<br>another answer. For choices that are theirs: genre, key, tempo, structure, sound, which version.<br>Needs the editor open (open_ui or medit ui); otherwise ask in the conversation. | `mcp_server.py:1203` |
| `remember` | `note: str`<br>`section: str = 'general'` | Save to the memory shared by ALL songs (MEMORIA.md) a preference of the user: usual tempos and<br>genres, favourite sounds and chains, master loudness, where exports go, things to avoid. One short,<br>concrete line. section groups: preferences, sounds, mix, genres... | `mcp_server.py:1217` |
| `forget` | `match: str` | Remove from the shared memory the entries containing ``match``. | `mcp_server.py:1225` |
| `memory` | （无参数） | The whole memory shared by all songs, and where its file is. | `mcp_server.py:1231` |
| `report_issue` | `kind: str`<br>`title: str`<br>`details: str = ''`<br>`tool: str = ''` | Log what is broken/clumsy/missing (kind: bug, scomodo, sbagliato, manca, lento), then go on. | `mcp_server.py:1156` |
| `system_info` | （无参数） | medit version, optional parts, ffmpeg, where settings and memory live, and whether the web<br>editor is open. | `mcp_server.py:1237` |

## DSH 插件覆盖情况

| 分类 | 工具数 | 在 DSH 里怎么用 |
|---|---|---|
| 工程与歌曲 | 13 | Agent 通过 `mcp__medit__project_create` / `project_open` 等直接驱动工程；`batch` 可把多次编辑压成一次原子调用。 |
| 轨道与乐器 | 9 | `add_track`/`set_track`/`set_instrument` 直接改工程结构与音色，`list_sounds`/`instrument_params` 供 Agent 检索可用预设。 |
| 音频片段与音符 | 18 | 音符级与片段级编辑（`add_notes`/`edit_notes`/`quantize`/`humanize`…）全部可由 Agent 单次调用完成。 |
| 编曲与作曲 | 10 | `add_chords`/`add_melody`/`add_drums`/`structure` 让 Agent 依据乐理生成整首骨架，`music_reference` 提供调式参考。 |
| 效果、总线与混音 | 14 | `add_effect`/`apply_chain`/`set_automation`/`set_master` 用于自动混音与母带处理。 |
| 分析与预览 | 6 | `analyze_mix`/`analyze_audio`/`review_song` 返回可量化的体检结果，`preview` 返回总览图/结构化视图。 |
| AI 与生成 | 12 | 调用外部 AI 后端（ComfyUI ACE-Step、ElevenLabs、Replicate、Applio/UVR、Demucs）；未配置时由 `ai_status`/`stem_models` 明确报告不可用。 |
| 导入导出 | 5 | `export_*` 仅在用户明确要求时调用；`import_midi`/`import_audio` 用于把外部素材引入工程。 |
| 编辑器界面 | 2 | `open_ui` 打开 Web DAW（`medit ui` 同款界面）并与 MCP 共享同一首歌曲，`close_ui` 关闭。 |
| 协作、记忆与元信息 | 6 | `ask_user` 在编辑器里弹出选项式提问，`remember`/`memory` 提供跨歌曲长期记忆，`system_info` 汇报版本与可选组件。 |
| **合计** | **95** | 全部 95 个工具均通过 MCP 连接以 `mcp__medit__<tool>` 形式对 Agent 可用。 |

### 结论：无功能缺口

- **全部 95 个 MCP 工具都能被 DSH Agent 通过 MCP 连接调用**，形式为 `mcp__medit__<tool>`；本清单逐个列出了名称、参数与原始描述，可逐条核对。
- Web UI（`medit ui`，默认 `127.0.0.1:8780`）在同一 FastAPI 应用上额外挂载了完整的 medit DAW 前端，可由 DSH 插件以 **iframe** 嵌入到插件面板中；因此除 MCP 工具外没有额外的「只能手动操作」能力。
- **仅在 DAW（编辑器）打开时才有意义的工具**：`open_ui`、`close_ui`、`ask_user`、`preview`。其中 `ask_user` 依赖编辑器弹窗接收回答；`open_ui` 负责启动/接管编辑器。
- **纯 headless（无需 DAW）即可工作的工具**：其余工具，包括工程/轨道/音符/编曲/效果/分析/AI/导入导出/记忆类，均在 `medit-mcp` 的 stdio 进程中直接操作内存中的 `Store`，不依赖浏览器。
- 文档事实来源：`backend/medit/mcp_server.py`（工具注册与 docstring）、`backend/medit/cli.py`（`ui` 子命令参数）、`backend/medit/api.py`（FastAPI 应用与 `/mcp/` 挂载）、`pyproject.toml`（依赖与入口点）。


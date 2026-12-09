# Soul Engine Studio Streamlining & Production Polish

Consolidate Soul Engine around Manual Studio and Character Card V2 JSON as the single source of truth, unify journals and diaries into a single **Lore & Journals** inspector tab with Kind filtering, optimize chat system-prompt context assembly, and remove premature Group Chat and Community navigation bloat while preserving all Supabase tables and data intact.

## User Review & Critical Decisions

> [!IMPORTANT]
> The following architectural and UX choices have been aligned and confirmed for implementation:

- **Confirmed Decision 1 (AI Generation Placement)**: Fold AI prompt generation ("Generate from Prompt") into Manual Studio via a prominent action button in the top sticky header action bar beside Save and Cancel, opening an inline concept forge dialog that populates the draft sections.
- **Confirmed Decision 2 (Unified Lore & Journals Entry Creation)**: Unify `journals` and `diaries` in the Soul Inspector under a single **Lore & Journals** tab with a segmented `Kind` filter (`All`, `Lore`, `Diary`). Provide a single "+ Add Entry" button featuring a Kind selector (`Lore` or `Diary`) backed directly by their respective Supabase tables.
- **Confirmed Decision 3 (System-Prompt Context Assembly Budget)**: Chat system-prompt assembly will inject all pinned entries plus strictly up to the top 6 most relevant/recent memories and top 6 most relevant/recent lore/journal entries, avoiding token bloat.
- **Confirmed Decision 4 (Navigation Focus)**: Hide premature Group Chat and Community Catalog buttons from the main desktop icon rail, sidebar roster tabs, and roster view to keep the workspace dedicated to 1-on-1 Souls, Chat, and Voice Calls. All database tables, types, and backend functions remain 100% intact.

---

## 1. Overview & Core Concept

- **What It Does**: Streamlines Soul Engine's companion creation and management workflow by removing fragmented modals and routes (Prompt Forge, 41-question tour, duplicate flat-JSON exporters) in favor of a cohesive, high-fidelity Manual Studio. It unifies scattered diary and journal views into a singular Lore & Journals interface, optimizes LLM context tokens during chat turns, and focuses navigation purely on 1-on-1 companion intimacy and voice interactions.
- **Target Audience / Persona**: Users, character designers, and companion authors who want deep control over AI personality layers without navigating redundant wizard corridors or suffering prompt context degradation.
- **Key Value**: Immediate access to full companion customization, instant AI prompt expansion right inside the editor, organized world lore and daily diaries in one place, leaner token consumption, and an uncluttered navigation workspace.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Soul Creation & Editing**:
   - Clicking "New Soul" or editing an existing Soul directly opens **Manual Studio** (zero modal selector stepping stones).
   - In the header, a new `"Generate from Prompt"` button allows users to enter a prompt concept or select from curated presets, tuning dynamism and realism depth. Hitting generate populates all 5 studio sections inline.
   - Each studio section (01 Identity, 02 Psychology, 03 Voice & Cadence, 04 Visuals & Voice, 05 Autonomy) features an inline `"Randomize Section"` action to quickly iterate on specific dimensions without losing other manual customizations.
   - Exporting produces Character Card V2 JSON (`.soul.json`) or embedded `.soul-card.png`. Importing seamlessly accepts both modern V2 cards and legacy flat-JSON files.

2. **Soul Inspector (Lore & Journals)**:
   - In the Soul Inspector drawer (`MemoryDrawer.tsx`), the tabs are updated to: **Mind Map**, **Memory**, **Lore & Journals**, **Schedule**.
   - Under **Lore & Journals**, users see a segmented control for `Kind`: `[All]` · `[Lore]` · `[Diary]`.
   - Lore items show their keywords, pinned badges, and content; Diary entries display dates, moods, and written thoughts.
   - Clicking `"+ Add Entry"` opens a unified creation form with a Kind selector (`Lore` or `Diary`), routing inserts directly to the corresponding Supabase tables (`journals` or `diaries`).

3. **Workspace Navigation**:
   - Desktop Slim Icon Rail: Contains User Profile, 1-on-1 Chat, Connected Accounts, Living Portrait Studio, and Studio Settings. Premature "Group Chats" and "Community Catalog" buttons are removed from active navigation.
   - Sidebar Roster: Directly displays the list of 1-on-1 Souls with quick status, unread indicators, and "+ New" button. The dual `Souls | Groups` tab switch is cleanly retired.
   - Souls Roster View: Focused on companion cards with V2 export/import, search, and voice previews.

### Visual Identity & Theme
- **Dominant Neutral Canvas**: Deep Obsidian (`#09090B`) in dark mode and warm bone paper (`#FAF8F5`) in light mode with crisp hairline borders (`#27272F` / `#E6E1DA`).
- **Accent Rhythm**: Crimson Rose (`#D94A56`) reserved for active tabs, primary CTAs, and focused states (strict 60-30-10 distribution).
- **Typography & Hierarchy**: `Plus Jakarta Sans` / `Outfit` for display headers with balanced line wraps; clean monospace numerals (`tabular-nums`) for token estimates and timestamps; zero static pill wrappers.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Direct Manual Studio Entry vs. Mode Selector Modal**:
  - *Chosen Approach*: Open Manual Studio immediately upon clicking create or edit. AI prompt generation is available as a top toolbar tool rather than a blocking fork in the user journey.
  - *Why*: Reduces clicks, eliminates dead-end routes, and allows users to fluidly combine AI generation with manual fine-tuning.
  - *Alternatives Considered*: Keeping the 3-card chooser modal, which added cognitive load and hid manual controls behind an extra step.

- **Decision 2: Character Card V2 JSON as Canonical Standard**:
  - *Chosen Approach*: Standardize all export actions on Character Card V2 JSON format with full `soul_engine_ext` metadata, while maintaining a robust backwards-compatible parser for older flat-JSON imports.
  - *Why*: Character Card V2 is the community and industry standard for rich character cards with lorebooks, greetings, and extensions. Eliminates confusing duplicate templates.

- **Decision 3: Unifying Journals and Diaries in UI while Preserving Supabase Tables**:
  - *Chosen Approach*: Present a combined Lore & Journals interface with Kind filtering backed by the existing `journals` and `diaries` tables in Supabase.
  - *Why*: Users think of character knowledge and diary logs as related companion lore; keeping the underlying tables separate guarantees zero data loss and preserves existing database schemas.

- **Decision 4: Capping Chat System-Prompt Context**:
  - *Chosen Approach*: Inject all pinned items plus top 6 relevant memories and top 6 relevant lore entries into the system instruction.
  - *Why*: Prevents unbounded context growth as companion history expands, protecting token budgets, response latency, and model focus.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```
┌────────────────────────────────────────────────────────────────────────┐
│                        App Navigation Shell                            │
│  [Desktop Icon Rail]  ──>  [1-on-1 Chat] | [Souls] | [Portrait] | [Settings]
│  [Mobile Bottom Bar]  ──>  [Chats] | [Souls] | [Memory] | [Studio]     │
└────────────────────────────────────┬───────────────────────────────────┘
                                     │
           ┌─────────────────────────┴────────────────────────┐
           ▼                                                  ▼
┌──────────────────────────────┐              ┌──────────────────────────────┐
│     Manual Soul Editor       │              │      Memory Drawer UI        │
│  - 5-Section Deep Authoring  │              │  - Mind Map Inspector        │
│  - Inline "Generate Prompt"  │              │  - Long-Term Memory          │
│  - Per-Section Randomizers   │              │  - Lore & Journals (Unified) │
│  - V2 JSON & PNG Card Export │              │    ├─ Filter: All|Lore|Diary │
│  - Backward-compat Importer  │              │    └─ Add Entry (Kind switch)│
└──────────────┬───────────────┘              └──────────────┬───────────────┘
               │                                             │
               ▼                                             ▼
┌──────────────────────────────┐              ┌──────────────────────────────┐
│     Memory & Context Engine  │              │     Supabase Cloud State     │
│  - Pinned Entries (Always)   │              │  - souls table               │
│  - Top 6 Relevant Memories   │              │  - memories table            │
│  - Top 6 Relevant Lore/Diary │              │  - journals table            │
│  - 6-Layer Mind Map Block    │              │  - diaries table             │
└──────────────────────────────┘              └──────────────────────────────┘
```

### Data Model & State Handlers

1. **Soul Creation Engine (`soulCreationEngine.ts`, `ManualSoulEditor.tsx`, `SoulCreationStudioModal.tsx`)**:
   - `SoulCreationStudioModal`: Directly renders `ManualSoulEditor` with initialized draft or empty template.
   - `ManualSoulEditor`:
     - Adds `"Generate from Prompt"` toolbar trigger with concept input, archetype preset chips (`PROMPT_FORGE_PRESETS`), dynamism slider, and real-time generation via `forgeSoulFromPrompt`.
     - Adds per-section randomizer actions:
       - `handleRandomizeIdentity()`: rolls worldview, temperament, shadow traits, astrological blueprint.
       - `handleRandomizePsychology()`: rolls vices, coping mechanisms, triggers, hard boundaries.
       - `handleRandomizeCadence()`: rolls capitalization, punctuation, slang, length, and emoji restraint.
       - `handleRandomizeVisuals()`: rolls outfit, room, expression, and voice.
       - `handleRandomizeMindMap()`: populates core anchors and psychological themes.
     - Export: Uses `exportSoulCard` for V2 JSON and `renderExportPngBlob` for PNG cards. Removes duplicate flat-JSON template copy button.
     - Import: Keeps `parseImportedCard` with backward compatibility for flat JSON, Tavern V2, and Dollhouse exports.

2. **Soul Inspector (`MemoryDrawer.tsx`)**:
   - Replaces `subTab` choices `['diary', 'journals']` with `['lore_journals', 'Lore & Journals']`.
   - Introduces `kindFilter`: `'all' | 'lore' | 'diary'`.
   - Merges `soulJournals` and `soulDiaries` into a unified list view sorted by creation date/timestamp with clear Kind indicators.
   - Unified add modal/inline form with Kind toggle (`Lore` vs `Diary`), dispatching cleanly to `onAddJournal` or `onGenerateDiaryNow`/manual diary handler.

3. **Context Assembly Optimization (`memoryEngine.ts`, `ChatView.tsx`)**:
   - `matchJournalEntries`: Retains all pinned lore items (`pinnedAlways: true`) + top relevant matched entries up to a limit of 6.
   - `retrieveRelevantMemories`: Retains all pinned memories (`pinned: true`) + top scored memories up to a limit of 6.
   - `buildSoulSystemInstruction`: Enforces that only the filtered pinned + top 6 memories and pinned + top 6 lore entries are injected into the LLM system instruction.

4. **Navigation Cleanup (`App.tsx`, `ControlCenterSidebar.tsx`, `SoulsRosterView.tsx`)**:
   - `App.tsx`: Removes Group Chat (`Users`) and Community Hub (`Globe`) buttons from the left icon rail. Keeps state handlers and modals in place without active nav triggers.
   - `ControlCenterSidebar.tsx`: Removes the `Souls | Groups` segmented switch from the sidebar header, directly listing 1-on-1 Souls.
   - `SoulsRosterView.tsx`: Hides Community and New Group buttons and the bottom Group Chats list.

---

## 5. Verification Plan

1. **Unit Tests**:
   - Run `bun test` to verify all 97+ existing tests pass.
   - Update/add tests in `soulCreationEngine.test.ts` and `memoryEngine.test.ts` to verify the streamlined generation, V2 card export, and context assembly limits.
2. **Type Checking & Linting**:
   - Run `npm run lint` (`tsc --noEmit`) to verify zero TypeScript errors.
3. **Production Build**:
   - Run `compile_applet` / `npm run build` to verify clean bundle compilation.

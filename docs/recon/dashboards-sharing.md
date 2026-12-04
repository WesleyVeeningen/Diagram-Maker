# Recon: dashboards, actions, stories, sharing and interaction

Research for issue #6 (feeds the architecture plan in #10). It covers how Tableau Desktop and Tableau Server/Cloud handle these features, so we can copy **how they work**, not how they look.

Sources are Tableau's public help pages (listed at the end). A claim we could not confirm there is marked **[unverified]**. Notes headed **For us** are recommendations for Diagram Maker, not facts about Tableau.

---

## 1. Dashboards

A dashboard is a canvas that holds several views (worksheets) plus extra objects. It does not hold data of its own. Every view on it points to a worksheet in the same workbook, so editing that worksheet changes the dashboard too.

### 1.1 Objects you can place

| Object               | What it does                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| Sheet (worksheet)    | A view. Its legends, filter cards and parameter controls come with it.                                     |
| Horizontal container | Lays out its children left to right.                                                                       |
| Vertical container   | Lays out its children top to bottom.                                                                       |
| Text                 | Rich text. It can insert dynamic values such as the sheet name or parameter values **[unverified]**.       |
| Image                | A local image or a URL, with fit, center and an optional link.                                             |
| Web page             | An embedded URL (iframe). URL actions can target it.                                                       |
| Blank                | A spacer.                                                                                                  |
| Navigation button    | Goes to another sheet, dashboard or story.                                                                 |
| Download button      | Exports the dashboard as PDF, PowerPoint or image, or exports crosstab data **[unverified for crosstab]**. |
| Extension            | Third-party code in a sandbox. Out of scope for us.                                                        |

### 1.2 Tiled vs. floating

- **Tiled:** objects sit in a tree of layout containers. No object overlaps another. Resizing one tile resizes its siblings. Dropping an object onto the canvas splits an existing tile: the drop indicator shows which edge (left, right, top, bottom) the new tile will take.
- **Floating:** an object has an absolute `x, y, width, height` in pixels and a z-order. It can sit on top of tiled content. It does not move when the dashboard reflows.
- New objects get the mode chosen in the Objects pane. Holding **Shift** while dragging flips the mode for that one drop.
- You can switch an object between tiled and floating at any time. When a floating object is changed to tiled, it is inserted back into the tree at the nearest drop position **[unverified]**.
- The **Layout pane** shows the **item hierarchy** (the container tree), exact position and size for floating items, plus padding, border and background.

**Rules**

- Each tile has outer padding (space to its neighbours) and inner padding (space inside its border).
- A container can **distribute contents evenly**, which makes its children equal size along its axis.
- A tile can have a fixed width or height. The other tiles in the container then share what space is left.
- Floating objects can be hidden and shown with a **show/hide button**. This works mainly on floating containers.

**Edge cases**

- A container that loses its last child is removed **[unverified]**.
- If the dashboard is resized smaller, a floating object can end up partly or fully outside the canvas. It keeps its absolute position and is clipped.
- Overlapping floating objects: the last one in z-order catches clicks.
- Deep nesting of containers makes drag-and-drop hard to aim. Tableau users are known to struggle with this ("container hell"). **For us:** show the container outline and depth while dragging.

### 1.3 Sizing

A dashboard has one of three size modes:

| Mode          | Behaviour                                                                                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fixed**     | Exact pixel size, picked from presets (desktop browser, laptop, letter page, and so on) or set by hand. Looks the same everywhere. Can be cached on the server. |
| **Automatic** | Fills the window it is shown in. Tiled layout reflows. Floating objects keep their pixel positions, which can look wrong on other screens.                      |
| **Range**     | Has a minimum and maximum size. Below the minimum, scroll bars appear. Above the maximum, empty space is added around the dashboard.                            |

Each sheet inside a dashboard also has its own **Fit** setting: Standard, Fit width, Fit height or Entire view. That setting decides whether the chart scrolls or squeezes inside its tile.

**Edge cases**

- Automatic mode with floating objects is the most common source of "looks broken on my screen" complaints. **For us:** warn when floating objects are used with automatic size.
- A sheet set to Standard fit in a small tile shows scroll bars inside the tile.

### 1.4 Things that happen automatically

- When you add a sheet, its legends, filter cards and parameter controls are added too, as tiles in a container on the right **[unverified for exact placement]**.
- When you remove a sheet, the legends and filter cards that belong only to it are removed as well **[unverified]**.
- When you add the first sheet, a **Use as filter** button appears on its tile. Clicking it creates a filter action from that sheet to all other sheets on the dashboard. This is the fastest way to get cross-filtering.

### 1.5 Device layouts

- One dashboard can have **Default** plus optional **Desktop**, **Tablet** and **Phone** layouts.
- Each device layout starts as a copy of Default and takes its size and items from it.
- An item can only appear in a device layout if it is in the Default layout. Removing an item from Default removes it from all device layouts.
- The Phone layout is **auto-generated** from Default by stacking items vertically. If you edit it, you lock it, and later changes to Default no longer carry over. If you leave it unlocked, it keeps following Default.
- A device layout can keep the Default size or use **Fit all**, which resizes items to the device frame.
- **Which layout is shown** depends on the _smallest_ dimension of the frame the dashboard sits in, not on the device type:
  - 500 px or less: Phone
  - 501 to 800 px: Tablet
  - over 800 px: Desktop
- An embed can force a layout with the `:device=phone|tablet|desktop` parameter.

**Edge cases**

- A small desktop browser window can get the Tablet layout. This is by design.
- If a device layout is missing, the next larger one is used, ending at Default **[unverified]**.

**For us:** v1 can ship Default only. Add device layouts later, but keep the layout model in `src/spec` as "a base layout plus optional per-device overrides keyed by breakpoint", so adding them later does not change the format.

---

## 2. Actions

Actions make views on a dashboard (or worksheet) respond to the user. Every action has:

- **Source sheets:** where the user clicks.
- **Run on:** Hover, Select or Menu.
- **Target:** the sheet, field, parameter, set or URL the action changes.
- **Clearing the selection:** what happens when the user clicks empty space or presses Escape.

### 2.1 Run on

| Trigger    | Meaning                                                                                                                                                              |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hover**  | Runs when the pointer rests on a mark. Good for highlight.                                                                                                           |
| **Select** | Runs on click. Ctrl/Cmd-click or drag-select picks more than one mark.                                                                                               |
| **Menu**   | Shows the action as a link in the tooltip (left-click on Server/Cloud, right-click on Desktop). Good for URL and filter actions that should not fire on every click. |

A **Run on single select only** option exists for filter actions, so the action fires only when exactly one mark is selected **[unverified for which action types support it]**.

### 2.2 Order of execution

When one click fires several actions, they run in this order:

1. Parameter
2. Set
3. Filter
4. Go to sheet
5. Highlight
6. Go to URL

Within one type, actions run in **alphabetical order by name**. This matters because a parameter action can change what a filter action then sees.

### 2.3 Filter actions

- Selecting marks in the source sheet filters the target sheets to the values of those marks.
- **Target filters:**
  - _All fields_: filter on every dimension of the selected marks.
  - _Selected fields_: you pick source field to target field pairs. This is needed when the two sheets use different data sources, or when you only want to filter on, for example, Region and not Region + Month.
- **Clearing the selection** gives one of three results:
  - _Keep filtered values_: the target stays filtered.
  - _Show all values_: the filter is removed.
  - _Exclude all values_: the target shows nothing until something is selected. Used for master-detail layouts.
- The resulting filter shows up as a temporary **action filter** on the target sheet's Filters shelf. In our filter order it runs as a dimension filter **[unverified for exact position]**.
- A source can target sheets on another dashboard. The user is then taken to that dashboard.

**Edge cases**

- A target sheet that uses a different data source and has no field mapping: the action does nothing, or filters on nothing **[unverified]**.
- A source sheet can also be its own target. This filters the source view itself, which usually feels broken.
- Selecting a mark on an aggregated measure-only view (no dimensions) gives no values to filter by.

### 2.4 Highlight actions

- Selecting or hovering marks in the source makes the matching marks in the target stand out. All other marks are dimmed. Nothing is removed from the view.
- **Target highlighting:** _All fields_, _Selected fields_, or _Dates and times_ (matches on a date part such as month).
- Clicking a **color legend** item highlights the marks of that value. This is a built-in highlight that needs no action.
- The **highlighter** card is a search box that highlights matching values as you type.

**Edge cases**

- Highlighting on a field that is not in the target view does nothing for that target.
- Highlighting many marks at once dims almost nothing, so the effect is hard to see.

### 2.5 URL actions (Go to URL)

- Opens a URL built from a template, for example `https://example.com/search?q=<Customer Name>`.
- Field values, filter values, parameters and sheet name can be inserted with `<Field>` placeholders.
- **Target:** a new browser tab, the same tab, or a Web Page object on the dashboard.
- Options: **URL encode data values**, and **Allow multiple values** with a delimiter (for example `,`) and an escape character for when the delimiter appears in a value.

**Edge cases**

- A placeholder for a field that is not in the view (and not on Detail) cannot be filled. Users then add the field to the Detail card so the value is available.
- Values with `&`, `#` or spaces break the URL unless they are encoded.
- `mailto:` URLs also work **[unverified]**.

### 2.6 Parameter actions

- Clicking a mark sets a **parameter** to the value of a field on that mark.
- If more than one mark is selected, an **aggregation** combines the values (Sum, Average, Min, Max and so on, for numbers) **[unverified for string fields]**.
- **Clearing the selection:** keep the current value, or set the parameter back to a given value.
- The field must fit the parameter's data type and allowed values. Values outside a parameter's list or range are not accepted **[unverified]**.

### 2.7 Set actions

- Clicking marks changes the members of a **set**.
- **Running the action:** _Assign values to set_ (replace), _Add values to set_ or _Remove values from set_.
- **Clearing the selection:** _Keep set values_, _Add all values to set_ or _Remove all values from set_.
- Typical use: drill down in place, or "show this category vs. all others" on another sheet.

**Edge cases**

- Add and Remove modes collect values over several clicks. The set then depends on click history, which is hard to understand. **For us:** v1 should support _Assign_ only.

### 2.8 Go to sheet

- Clicking a mark goes to another sheet or dashboard. Navigation buttons do the same without a mark.

**For us:** v1 needs **filter** and **highlight** actions, plus the "Use as filter" shortcut. That is the definition of done in the epic. Parameter and set actions come later (both need #11's parameter and set types first). Keep the six-step order and the alphabetical tie-break from day one, because it is hard to change once users depend on it.

---

## 3. Stories

A story is a sequence of **story points**. Each point shows one sheet or dashboard with a **caption**, and presents a step in a data narrative.

**Rules**

- A story point **references** a sheet; it does not copy it. It saves the _state_ of the view on top: filter values, parameter values, selection and sort **[unverified for full list of state]**. Editing the sheet itself changes every story point that uses it.
- If you interact with a story point (filter or select something), the point shows that it has changed and offers **Update** (save the new state) and **Revert** (go back).
- Navigator styles: caption boxes, numbers, dots, or arrows only.
- A story has its own size, like a dashboard. The dashboard inside each point is fitted into it.
- Story points can be duplicated, reordered by drag, and deleted.
- A story cannot contain another story.

**Edge cases**

- Deleting a sheet used by a story point breaks that point (the user is warned first) **[unverified]**.
- A dashboard with a larger fixed size than the story is clipped or scrolls inside the story.

**For us:** stories are a stretch goal (slice 8). Model a story point as `{ sheetId, caption, stateOverride }`, where `stateOverride` is a small patch of filter, parameter and selection state over the referenced sheet. That fits the spec approach where every change is a spec change.

---

## 4. Sharing

### 4.1 File formats

| Format                             | Contents                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Workbook (`.twb`)**              | XML with sheets, dashboards, stories, calculations and the connection details. No data. Opening it needs access to the original data. |
| **Packaged workbook (`.twbx`)**    | A zip that holds the `.twb` plus local data files, extracts and images. Can be opened anywhere.                                       |
| **Data source (`.tds` / `.tdsx`)** | Only the connection and field metadata (and data, for the packaged version). Reusable across workbooks.                               |
| **Extract (`.hyper`)**             | A data snapshot in a columnar file.                                                                                                   |
| **Bookmark (`.tbm`)**              | A single sheet.                                                                                                                       |

- When downloading from Server/Cloud, a workbook with an extract comes back as `.twbx`; one with a live or published connection comes back as `.twb`.
- Content in these files is plain text inside, so filter values and data can be read by anyone who opens them.

**For us:**

- `.dmw` (or similar): the versioned JSON spec, no data. This matches `.twb`.
- `.dmwx`: a zip with the JSON spec plus Parquet copies of the loaded files. This matches `.twbx`.
- Put a `specVersion` field in both, and write a migration step on load. We do not know yet whether Tableau migrates older files on open or keeps them as they are **[unverified]**; for us, migrating on load is simplest.

### 4.2 Publishing

- From Desktop, a workbook is published to a **project** on a Server or Cloud **site**.
- Choices when publishing:
  - Which sheets to include. Hidden sheets are not shown as tabs.
  - **Show sheets as tabs** on or off. Off means viewers can only reach other sheets through actions or navigation buttons.
  - Data: **embed** the data source in the workbook, or **publish it separately** and connect to that.
  - Credentials: **embed** the password, or **prompt** each viewer.
  - Extract refresh schedule.
- Published data sources can be shared by many workbooks and are refreshed once.

### 4.3 The web viewer

- Shows a published workbook in the browser. Viewers can filter, select, hover and run actions, but cannot change the design unless they have web edit rights.
- Toolbar: undo, redo, revert (back to how it was published), refresh, pause updates, **custom views**, alerts, subscribe, share link, download, comments, full screen.
- **Custom views:** a viewer can save their own filter and selection state under a name and optionally make it their default.
- **Subscriptions:** a scheduled email with an image or PDF of a view.
- **Data-driven alerts:** an email when a measure crosses a threshold.

### 4.4 Permissions

- Permissions are set on **projects**, and can be locked so workbooks inside inherit them.
- **Site roles** set the maximum anyone can do: Creator, Explorer (can publish), Explorer, Viewer, Unlicensed.
- **Capabilities** are switched on per user or group, each one Allowed, Denied or Unspecified. Examples on a workbook: View, Filter, Add comment, Download image/PDF, Download summary data, Download full data, Share customized, Web edit, Download/Save a copy, Overwrite, Delete, Set permissions.
- **Templates** (View, Explore, Publish, Administer) are presets of capabilities.
- **How conflicts are resolved:** a rule for the user beats rules from their groups. Among groups, Denied beats Allowed. Unspecified counts as Denied at the end. Owners and admins can always do everything.

### 4.5 Embedding

- Embed code is an iframe or, in newer versions, a web component (`<tableau-viz src="…">`) from the Embedding API.
- URL parameters control the embedded view, for example:
  - `:embed=y` for the embedded chrome
  - `:toolbar=no|top`
  - `:tabs=no`
  - `:device=phone|tablet|desktop`
  - `:refresh=y` to skip the cache
  - `:revert=all` to reset the viewer's changes
- **Filters** can be passed in the query string: `?Region=East,West`.
- A JavaScript API lets the host page read and set filters, parameters and selection, and listen to mark selection events.
- Viewers must sign in, unless the view is on Tableau Public or the site uses single sign-on or connected apps (JWT).

**For us:** v1 sharing is a **read-only viewer link** (slice 7). Plan for:

- a viewer route that loads a spec plus data and turns off editing,
- URL parameters for filters (`?f.Region=East`) and device (`?device=phone`),
- no accounts or permissions yet. Leave a `permissions` field out of the spec for now; add it when there is a server.

---

## 5. Interaction details

### 5.1 Undo and redo

- Undo history is **per workbook**, not per sheet. Undo can take you back to a different sheet if that is where the last change was made.
- History is **unlimited** and lasts until the workbook is closed. It is **not saved** in the file **[unverified]**.
- Almost every change counts: dragging fields, formatting, renaming, creating calculations, dashboard layout.
- Changing which sheet you look at does not count as a step on its own.
- On the web, undo, redo and revert are toolbar buttons.

**For us:** the epic's plan (a command pattern over spec changes) fits this exactly. Rules to settle in #10:

- **Selection** and **hover** do not go in the undo history.
- Filter, parameter and set changes made through actions _do_ go in the history, because they change the view.
- A drag that ends where it started does not create a step.
- Fast repeated edits (typing in a text box, dragging a size slider) are merged into one step.

### 5.2 Keyboard shortcuts (Tableau Desktop)

Windows keys first, Mac keys in brackets.

| Action                                                              | Keys                                                                                    |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| New workbook                                                        | Ctrl+N (Cmd+N)                                                                          |
| Open                                                                | Ctrl+O (Cmd+O)                                                                          |
| Save                                                                | Ctrl+S (Cmd+S)                                                                          |
| New worksheet                                                       | Ctrl+M (Cmd+T)                                                                          |
| Connect to data                                                     | Ctrl+D (Cmd+D)                                                                          |
| Undo                                                                | Ctrl+Z (Cmd+Z)                                                                          |
| Redo                                                                | Ctrl+Y (Cmd+Shift+Z)                                                                    |
| Put selected field on a shelf                                       | Alt+Shift+ a letter, e.g. C for Columns, R for Rows **[unverified for the letter map]** |
| Swap Rows and Columns                                               | Ctrl+W **[unverified; Mac key unknown]**                                                |
| Show Me on/off                                                      | Ctrl+1 (Cmd+1) **[unverified]**                                                         |
| Presentation mode                                                   | F7 (Cmd+Opt+Enter) **[unverified]**                                                     |
| Pause / resume auto updates                                         | F10 **[unverified]**                                                                    |
| Run update once                                                     | F9 **[unverified]**                                                                     |
| Refresh data source                                                 | F5 (Cmd+R) **[unverified]**                                                             |
| Play pages forward / backward                                       | F4 / Shift+F4                                                                           |
| Select all marks                                                    | Ctrl+A (Cmd+A) **[unverified]**                                                         |
| Clear selection                                                     | Esc **[unverified]**                                                                    |
| Next / previous sheet                                               | Ctrl+Tab / Ctrl+Shift+Tab **[unverified]**                                              |
| Copy field while dragging                                           | Ctrl-drag (Option-drag)                                                                 |
| Drop field with a menu (choose aggregation, discrete or continuous) | Right-drag (Option-drag on Mac) **[unverified on Mac]**                                 |

On the web, Tableau supports keyboard-only use for accessibility: Tab and arrow keys move focus, a key opens the context menu, and drag-and-drop has a keyboard alternative.

### 5.3 Drag-and-drop feedback

- While you drag a field, every shelf that accepts it is marked, and the one under the pointer stands out.
- On a shelf with other pills, an **insertion marker** shows where the pill will land.
- On an empty worksheet the view shows drop zones ("Drop field here") for rows, columns and the view itself.
- On a dashboard, the drop indicator shows which tile will be split and on which side. Floating drops show the outline at the drop position.
- Dragging a pill **off** its shelf, onto empty space, removes it. The pointer shows this before you let go.
- **Double-clicking** a field adds it to the view at a sensible place (measure to Rows or a text table, date to Columns, and so on) **[unverified for exact rules]**.
- Esc cancels a drag **[unverified]**.

**For us:** keep the drop-target logic as a pure function `canDrop(field, shelf, spec) -> 'yes' | 'no' | 'replace'`, so the UI and the tests use the same rules.

### 5.4 Tooltips

- Shown on hover (default) or only on click (**responsive** vs. **on hover** setting) **[unverified for setting names]**.
- The default tooltip lists every field used in the view with its value for that mark. The author can edit the text and insert fields.
- **Command buttons** in the tooltip: Keep Only, Exclude, Group members, Create Set, View Data. They can be turned off.
- **Allow selection by category:** clicking a value in the tooltip selects all marks with that value.
- Fields on the Tooltip card are available in the tooltip without changing the view.
- **Viz in tooltip:** another sheet can be shown inside the tooltip, filtered to the hovered mark.
- Menu-type actions show up as links at the bottom of the tooltip.

### 5.5 Select and highlight

- **Click** selects a mark. **Ctrl/Cmd-click** adds or removes a mark. **Drag** selects marks inside a rectangle. Radial and lasso selection tools are also available.
- Clicking a header selects all marks under it.
- Selected marks keep full color; the rest of the view is dimmed. This is the same look as highlighting.
- Clicking empty space, or pressing Esc, clears the selection.
- Selection also triggers the Select-type actions in section 2.

**Edge cases**

- Selection is kept by **value**, not by mark position, so it survives a re-sort **[unverified]**.
- If a filter removes a selected mark, it is dropped from the selection.

### 5.6 View Data

- Opens a grid with the data behind the selected marks (or the whole view if nothing is selected).
- Two tabs: **Summary** (the aggregated rows the view uses) and **Full data** / **Underlying** (the raw rows) **[unverified for current tab names]**.
- Options: show all fields or only the fields in the view; row count; **download** as CSV.
- Whether a viewer may see full data is a separate permission (Download full data) from summary data.

### 5.7 Export

| From                    | Formats                                                    |
| ----------------------- | ---------------------------------------------------------- |
| Desktop, a worksheet    | Image (PNG, JPEG, BMP, EMF), Data (CSV), Crosstab to Excel |
| Desktop, a dashboard    | Image; PDF via _Print to PDF_                              |
| Desktop, whole workbook | PDF of all sheets or selected sheets; PowerPoint           |
| Web viewer              | Image, Data, Crosstab, PDF, PowerPoint, Workbook           |

- PDF options: scope (whole workbook, active sheet, selected sheets), paper size, orientation, and whether to show the current selection.
- The image export can include or leave out the title, caption, legends and filter cards **[unverified]**.
- Export uses the **current state**: filters, selection and parameter values as they are now.

---

## 6. What to copy for v1

### 6.1 Keyboard shortcuts

Use Cmd on Mac and Ctrl elsewhere.

| Action                                   | Keys                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------- |
| Undo / Redo                              | Mod+Z / Mod+Shift+Z, plus Ctrl+Y on Windows                           |
| Save / Open                              | Mod+S / Mod+O                                                         |
| New worksheet                            | Mod+M                                                                 |
| Duplicate sheet                          | Mod+D **[ours; Tableau uses Ctrl+D for connect]**                     |
| Swap Rows and Columns                    | Mod+Shift+W **[ours; avoids clashing with close tab in the browser]** |
| Show Me on/off                           | Mod+1                                                                 |
| Clear selection, cancel drag, close menu | Esc                                                                   |
| Select all marks                         | Mod+A when the view has focus                                         |
| Delete selected pill or dashboard object | Delete / Backspace                                                    |
| Next / previous sheet                    | Mod+Alt+→ / Mod+Alt+← **[ours; browsers take Ctrl+Tab]**              |
| Presentation mode                        | F7                                                                    |
| Copy field while dragging                | Alt-drag                                                              |
| Toggle tiled/floating on drop            | Shift while dragging onto a dashboard                                 |

Browsers reserve some keys (Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+Tab), so we can't copy those from Tableau one to one.

### 6.2 Interactions

1. Drop targets marked while dragging, with an insertion marker on shelves. Drag a pill off a shelf to remove it.
2. Right-drag (or Alt-drag) drop menu to pick aggregation or discrete/continuous.
3. Double-click a field to add it to the view.
4. Click, Mod-click and drag-rectangle selection. Esc clears.
5. Default tooltip with fields and values, and Keep Only, Exclude and View Data buttons.
6. Color legend click highlights.
7. Filter and highlight actions with Hover, Select and Menu triggers, and the three clearing options.
8. "Use as filter" button on dashboard tiles.
9. Tiled layout with horizontal and vertical containers, plus floating objects. Fixed, Automatic and Range sizes.
10. Undo and redo over all spec changes, with selection and hover left out.
11. View Data (summary rows) with CSV download.
12. Export to PNG, SVG, CSV and PDF of the current state.
13. Save `.dmw` (spec only) and `.dmwx` (spec plus data), and a read-only viewer link.

### 6.3 Later

- Parameter, set, URL and go-to-sheet actions
- Device layouts
- Stories
- Custom views, subscriptions, alerts, comments
- Accounts, projects and permissions
- Embedding API and URL filter parameters beyond the basics

---

## Sources

- [Size and lay out your dashboard](https://help.tableau.com/current/pro/desktop/en-us/dashboards_organize_floatingandtiled.htm)
- [Create dashboard layouts for different device types](https://help.tableau.com/current/pro/desktop/en-us/dashboards_dsd_create.htm)
- [Embed dashboards](https://help.tableau.com/current/pro/desktop/en-gb/embed_dashboard.htm)
- [Embed code parameters for views](https://help.tableau.com/current/pro/desktop/en-gb/embed_list.htm)
- [Actions](https://help.tableau.com/current/pro/desktop/en-us/actions.htm)
- [Actions and dashboards](https://help.tableau.com/current/pro/desktop/en-us/actions_dashboards.htm)
- [Running actions](https://help.tableau.com/current/pro/desktop/en-us/actions_running.htm)
- [Parameter actions](https://help.tableau.com/current/pro/desktop/en-us/actions_parameters.htm)
- [Set actions](https://help.tableau.com/current/pro/desktop/en-gb/actions_sets.htm)
- [Advanced highlight actions](https://help.tableau.com/current/pro/desktop/en-us/actions_highlight_advanced.htm)
- [Tableau file types and folders](https://help.tableau.com/current/pro/desktop/en-us/environ_filesandfolders.htm)
- [Save your work](https://help.tableau.com/current/pro/desktop/en-us/save_savework.htm)
- [Publishing resources (REST API)](https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_concepts_publish.htm)
- [tabcmd commands](https://help.tableau.com/current/online/en-us/tabcmd_cmd.htm)
- [Keyboard shortcuts](https://help.tableau.com/current/pro/desktop/en-us/shortcut.htm)
- [Keyboard accessibility for Tableau on the web](https://help.tableau.com/current/pro/desktop/en-us/access_keyboard_navigation.htm)
- [Undo and redo](https://help.tableau.com/current/pro/desktop/en-us/inspectdata_undo.htm)
- [Zoom and pan views, and select marks](https://help.tableau.com/current/pro/desktop/en-us/inspectdata_pan_zoom.htm)

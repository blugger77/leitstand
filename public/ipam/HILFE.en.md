# Network plan – guide

The network plan is the network tool in Leitstand: IP address management (networks, addresses, VLANs, VRFs, ASNs, AD sites, locations), DHCP and DNS, devices, rack docs and plans, monitoring (devices and probes) and reconciliation with what is really going on in the network (OPNsense, UniFi, Proxmox). Who may do what is set by the IAM under Administration. It is only visible after signing in.

## How everything fits together

The network plan is **one** data model with several viewpoints. Every thing exists exactly once; the views just show it from their angle.

```
Tenant ── Space ── Network ── Address ──(MAC)── Device (CMDB)
                     │                           ├── Location
                     └── VLAN, VRF, zone         ├── Rack item ── Ports ── Far end
                                                 └── Health ◄── Sources (UniFi, Proxmox)
                                                        ▲  ◄── Device tests (probe at location)
                                                        │
Probes ── Tests ─┬─ Service tests (internet, DNS, web) ─┼──► shared alert list
                 └─ Device tests ── belong to device ───┘
Device profile ─── bundle of tests (ping, SNMP, API) with measurement profiles
IAM ────────────── Netzplan global → tenant → space (inheritance, override)
Safety net ─────── Undo · Time machine · Log · Accounting log
```

- **Tenant** – separates customers or areas of life (company, private …). It is chosen at the top right and applies to the whole tool: IPAM, DHCP, DNS, devices, locations, racks, plans, monitoring and Sync only show that tenant (and, unless autark, the global entries).
- **Space** – an address space of its own inside a tenant (or global). Networks may overlap between spaces. Rights can be granted down to the space.
- **Network and address** – the IPAM. An address can belong to a **device** (via the MAC).
- **Device (CMDB)** – the **one master record** for a thing in the network (in ITIL terms a configuration item): name (becomes host name and DNS name of all its addresses), MACs, location, vendor, model, serial number, lifecycle. The same device is mounted in the **rack** (item → “Device”) and has a **health** in **monitoring**. There is no second device list.
- **Location** – for a device it comes from three sources, in this order: set on the device → from the rack it is mounted in → default of the monitoring source. Networks inherit location, VLAN group, ASN and AD site from their parent network.
- **Rack docs** – show where a device is mounted and what is connected to which port (patch panel ↔ switch, outlet ↔ device). With monitoring you see the **real link** per port there.
- **Integrations** – connections to other systems, set up once under **Sync › Integrations** (address, credentials encrypted, space). **Sync** compares the plan with reality; **device monitoring** reads the state of the devices. Credentials never leave the server.
- **Monitoring** – two questions: **How is the device doing?** (*Monitoring › Devices* – health from UniFi, Proxmox and the probes' device tests) and **Does the service work from the users' point of view?** (*Monitoring › Probes* – service tests). Measuring never happens from the Leitstand server itself, but from the **probe at the location** (where the device is reachable) or via the central system (controller). Both report into **one shared alert list**.
- **IAM** – who may do what, under **Administration › IAM**. Rights are inherited from “network plan global” via the tenant down to the space; an entry on the space overrides what is inherited.
- **Safety net** – every change is a named action: **undo/redo**, the **time machine** saves whole states, the **log** and the **accounting log** show who did what and when. Measurements and alarms do not go through the journal – the system writes them itself.

## Undo and time machine

- **Undo/redo (Ctrl+Z / Ctrl+Y)** covers all areas: IPAM, DHCP, DNS records and zones, devices, locations – and now also **racks and items**, **plans**, the **monitoring configuration** (probes, tests, packages, groups, areas, boards, charts, thresholds, mutes, baselines), **sync** (integrations, schedules, ignored deviations), **device monitoring** (sources, assignments, adopted devices, mutes) and **import profiles**. The button names the action, e.g. “Rack deleted: Home Rack”.
- The **time machine** saves the same data. Excluded are probe registrations, monitoring settings and integration credentials – an old state would otherwise roll back keys and lock out enrolled probes (undo still works for them). Older states without rack or monitoring data leave these unchanged when restored.
- **Using the time machine:** “Save state” remembers the complete plan under a name; jumping back saves the current state first. A state is also created automatically every day (the last 30 are kept). The time machine also shows the latest changes; the button next to them goes back to just before that change.
- Not included are measurements, alert states and statistics – the system writes those continuously itself. Users, groups and rights (IAM) live in a database of their own with their own audit log; they do not jump back with the time machine.

## Navigation

- **Areas at the top:** IPAM · DHCP · DNS | Infrastructure · Monitoring | Plans – set apart on the right is **Sync** (covers several areas, with the number of open items).
- **Sub-bar:** shows the views of the active area – IPAM: networks, VLANs, VRFs, ASNs, zones, AD sites; Infrastructure: locations, racks, CMDB; Plans: diagrams; Monitoring: devices, probes (synthetic); Administration: IAM, data, attributes. Each area remembers the view used last.
- **Shortcuts:** Alt+1 … Alt+6 switch areas, Alt+7 opens Sync, Alt+8 Administration.
- **Tenant:** the top left shows which tenant you are in (Global or its name, “+ global” / “autark” / “read only”). Switch at the top right – with the selector or in the user menu; it applies to the whole tool. Tenants are created, edited, deleted and given global entries under **Administration › IAM**. In the IPAM tree the spaces still hang below their tenant.
- **User (top right):** shows who you are signed in as and your role (e.g. “Superuser”, “Private: read”). The menu: **My rights …** (what you may do where), switch tenant, **View as user or role …** (superusers only), **Users and rights …**, **Sign out**.
- **Administration (top right):** **IAM** (tenants, users, groups, rights), **Data** (import, export, data maintenance, time machine, log, settings) and **Attributes** (custom fields).
- **Quick jump (Ctrl+K):** type a network, device, location, VLAN, rack or view, pick with ↑/↓, Enter jumps there.
- **Narrow windows:** the sub-bar turns into a drop-down on the area (▾).

## Overview

The header has two rows: at the top left the **tenant** (Global or one tenant, marked “everything”, “+ global” or “autonomous”) and the **views** (Networks · management · Attributes and Reconcile), on the right language, **full screen** (the network plan remembers the choice and opens in full screen again next time; in full screen **Esc** only closes dialogs and menus, **holding Esc** or the button leaves full screen – in Chrome/Edge via HTTPS or localhost, other browsers leave full screen on Esc right away) and close (only via the X – Esc does not close the network plan). Below are the **actions** of the current view plus undo, templates, time machine and help. Import, export and data maintenance are under **Administration › Data**.

The views:

| View | Purpose |
| --- | --- |
| **IPAM** | Tree of all networks on the left, details and tables on the right – most work happens here |
| **DHCP** | Scopes, pools, reservations, utilisation and comparison with Kea |
| **DNS** | Your own BIND servers (ns1/ns2): setup, zones, records, check, reconciliation, queries, filter (block lists), statistics, backup |
| **Locations** | Locations with address/contact; they bundle VLAN group, ASN and AD site |
| **VLANs** | VLAN groups and VLAN IDs, with their usage in networks |
| **ASNs** | Autonomous systems with upstreams, peerings and a graphical plan |
| **AD sites** | Active Directory sites and which networks belong to them |
| **VRFs** | Routing instances with RD/RT and an overlap check |
| **Zones** | Security zones (e.g. DMZ, internal, management) and which networks belong to them |
| **CMDB** (Infrastructure) | The master record per device: name, MACs, location, vendor, model, serial number, lifecycle, addresses, monitoring |
| **Racks** | Racks with items, ports, cabling and power – with live state from monitoring |
| **Monitoring › Devices** | State of devices from UniFi and Proxmox: online, ports, PoE, firmware, load, alarms |
| **Monitoring › Probes** | Synthetic tests from sites: ping, DNS, HTTP, DHCP, speed test … with history and alarms |
| **Reconcile** | Integrations (OPNsense, UniFi, Proxmox, DNS, Ping), differences between plan and reality, schedules |
| **Administration › IAM** | Tenants, users, groups and rights (tree with inheritance), view as user or role |
| **Administration › Data** | Import, export, data maintenance, time machine, log, settings |
| **Administration › Attributes** | Custom fields for networks and addresses, with usage and clean-up |

The data is organised like this:

- **Tenant** (optional) – groups spaces, e.g. “Company A”, “Company B”, “Private”, “Production”, “Development”.
- **Space** – an independent address space (e.g. “Company”, “Home”, “Lab”). Networks may overlap between spaces.
- **Network** – a prefix such as `10.20.0.0/16`. Networks nest: `10.20.4.0/24` is automatically a subnet of `10.20.0.0/16`.
- **Address** – a single IP with hostname, MAC, description and status.

Almost everything works in three ways: via the **toolbar at the top**, via **right-click** (context menu) or with the **keyboard**. Every action opens a window that shows what will happen – only “Save” or “Apply” changes something. And everything can be **undone** (Ctrl+Z).

**Language:** switch between **EN** and **DE** at the top next to the title. The choice is remembered per browser. The data model (fields, status values, API) is always English.

## First steps

1. **Create a space** – button “Space”. On first start “My network” already exists.
2. **Create a network** – select a space or network in the tree, then “Create network” (or the **Ins** key). While typing, the window shows where the network belongs, how many hosts it has and whether it already exists.
3. **Split** – select the network, “Split”, choose the target size (e.g. /20 into 16 × /24).
4. **Label** – in the table on the right simply click on name, VLAN or location and type.
5. **Add addresses** – select a small network, “Add addresses”.

Tip: existing plans from Excel or EasyIP come in via **Administration › Data › Import (CSV/Excel/XML)**.

## Tenants and spaces

- **Create tenant** – “Tenant” button at the top. In the tree the tenant is at the top, its spaces below it.
- Below a tenant, create e.g. one space for all **private** and one for all **public** addresses.
- **Assign a space:** edit the space → “Tenant”. A new space created while a tenant is selected belongs to it straight away.
- Spaces without a tenant are listed below – tenants are optional.
- **Private and public separately:** edit the space → “Show private and public networks separately” (or right-click the space). The tree then shows two branches per address family: **IPv4 · private** (RFC 1918, CGNAT 100.64/10, link-local, loopback; for IPv6 ULA fc00::/7 and link-local) and **IPv4 · public**. The topmost network of a branch decides – its subnets stay together. The setting applies per space for all users.
- **Delete tenant:** either just the tenant (the spaces are kept, without tenant) or including all spaces, networks and addresses.

**Tenant view:** next to the language at the top, choose “Global” or one tenant. All views – tree, locations, VLANs, ASNs (including the plan), AD sites, VRFs, zones, attributes, templates and reconciliation – then show only its entries and the **global** ones.

**Global or per tenant:** locations, VLAN groups (with their VLANs), ASNs, AD sites, VRFs, zones, custom fields and templates have a tenant – or none, in which case they are **global** for all (e.g. a data centre used by several companies, or public upstream ASNs such as AS3320). Set it in the dialog or in the “Tenant” column. New entries get the tenant of the current view.

- A network of company A can only use entries of company A or global ones – the selection fields only offer those. Spaces without tenant use global entries only.
- An entry can only be assigned to a tenant if no other tenant uses it – otherwise the message lists who still uses it.
- ASNs of different tenants cannot be linked; global ASNs (upstreams) can be linked with all.
- **Moving a space** (edit space → tenant): if assignments in it do not fit the new tenant, the network plan lists them and removes them on request. Undo is possible.
- Without VRF, overlaps only count within one tenant – two companies may use the same private networks.
- **VLANs** have their own tenant; inside a VLAN group with a tenant, the group's tenant applies.
- In the ASN plan each AS shows at the bottom which tenant it belongs to, or “global”.
- **Autonomous** (edit tenant): the tenant manages everything itself – it does not see or use global entries, and its ASNs only link to its own. It can only be switched on once the tenant no longer uses any global entries.
- **Tenant separation on the server:** The tenant selected at the top acts like restricted permissions – even for superusers. The server then only returns its content (IPAM, DHCP, DNS, devices, racks, plans, probes, tests, packages, dashboards, charts, profiles, deployment areas, alerts, monitoring) and only accepts changes for it; global entries are read-only there and not visible at all for autonomous tenants. To change global entries, switch to **Global** at the top. Creating and deleting tenants stays allowed for the superuser inside a tenant too.
- **Global read via tenants:** Without an own permission on "Network plan global", a user reads global entries only if they have permissions in at least one **non-autonomous** tenant. Users with permissions only in autonomous tenants see nothing global.
- **Assign global entries** also covers racks, plans, probes, tests, test packages, measurement, device and threshold profiles, dashboards, charts, location groups, deployment areas, DNS servers and DNS zones – so older entries without a tenant end up with the right (autonomous) tenant. Built-in measurement and device profiles stay visible to everyone.
- **DNS servers** belong to a tenant or are shared infrastructure (edit server › tenant). If all DNS servers belong to one tenant, it also manages the filter, query log, proxy and import.
- **Assign global entries …** (Data menu or at the tenant): list of all global entries with “Used by”. If only one tenant uses an entry, that tenant is suggested; “Apply all suggestions” does it in one step. Entries used by several tenants stay global.
- An **integration** (reconcile) writes into one space and therefore belongs to that space's tenant.

## Tree and search

- **Expand/collapse** with the arrow on the left or by double-clicking the row.
- **Collapse other branches:** right-click a network (or “private”/“public”, IPv4/IPv6) → “Collapse other branches”. Within the same space only the path to this branch stays open – along with what is expanded below it; other spaces stay as they are.
- The **number in the box** is the prefix (/24). The colour shows the status: free, planned, reserved, assigned. A dashed border means: the network has subnets.
- Small tags on the right of a row show the **location** (code or “Transit”), **VLAN**, **ASN**, **Site**, **VRF** and the **security zone** (in its colour). They show where something is set – it applies to everything below. A **coloured** tag means: an inherited value is **overridden** here. The tooltip shows the value.
- **Show/hide tags:** right-click in the tree → “Hide/show zones in the tree” or “Hide/show locations in the tree” (also under Settings). Default: shown; the choice applies per browser.
- **Hide IPv6:** Settings → untick “Show IPv6 in the tree”. The IPv6 networks are kept, only their branch in the tree is left out – and with it the “IPv4” level: networks sit directly below the space (with the split view below “Private” and “Public”).
- **Guide lines:** the button next to the search shows or hides dashed lines. They show where a network range starts and ends. The setting is per browser.
- **Search** (Ctrl+F): address, network, name, VLAN, location … The search starts with **Enter** (the tree stays calm while typing – even with very many networks). The tree stays complete, hits are highlighted. **Enter** (again) jumps to the next hit, **Shift+Enter** to the previous one. An address such as `10.0.8.81` finds the network it lies in.

| Key in the tree | Effect |
| --- | --- |
| ↑ ↓ | previous/next row |
| → ← | expand/collapse or go to the parent network |
| Ins | create network |
| F2 | edit |
| Del | delete (with a choice of what exactly) |
| Ctrl+C / Ctrl+V | copy / paste structure (see “Copy and paste”) |

## Editing networks

- **Directly in the table:** click a cell (name, VLAN ID, VLAN name, custom fields …) and type. The row you are working in is highlighted. **Enter** or **↓** saves and moves one row down, **↑** one row up, **Tab** or **→** (at the end of the text) to the next field, **Shift+Tab** or **←** (at the start of the text) to the previous one, **Esc** discards. Status, location, zone, VLAN group, ASN, AD site and VRF are chosen directly in the row.
- **Complete:** “Edit” (F2) opens all fields including description and gateway.
- **Right-click** on a row shows all actions for this network.
- The **info fields** at the top (netmask, wildcard, broadcast, hex …) can be clicked to copy the value.

### Split, merge, tidy up

- **Split** – into all networks of one size, only into selected ones or into your own lines (e.g. `10.0.4.0/23` and `10.0.6.0/24`). Invalid entries are shown immediately. Under **Common values** you can set name (with `{n}` for the running number, e.g. `Office-{n}`), description, VLAN ID with step (110, 120, 130 …), VLAN name, location, zone and VRF for all new networks at once.
- **Create network** inside a selected network offers the same options under **Type**: one network or several subnets at once (all of one size, selected, entered).
- **Create free ranges** – fills gaps between existing subnets with networks as large as possible. Gaps also appear in the table as “not created” with a “Create” button.
- **Merge** – combine adjacent subnets into a larger network. Choose start network and size; what lies inside is kept as subnets. Also works starting from a single network (e.g. `10.0.4.0` → with `10.0.5.0` into a /23).
- **Remove parent network** – the network disappears, its subnets move up one level.
- **Delete subnets …** (right-click a network with subnets) – deletes all subnets. Their addresses are either **moved into the network** (kept with all their values) or **deleted too**.
- **Delete** – asks: only the network (content stays), only the subnets or everything including addresses. Selected networks can also be deleted in the network table. The confirmation shows what belongs to it: the **DHCP scope** (deleted too by default, undoable in the plan, on the DHCP server with the next push) and a **reverse zone** no other network needs any more (only if ticked – deleted on the DNS server right away, cannot be undone). A/PTR records of deleted addresses disappear with the next DNS push.
- **When creating**, the window offers under **DNS and DHCP** to create the missing **reverse zone** as well (otherwise the addresses get no PTR records) and – if a DHCP server is managed for the space – a **DHCP scope** with the largest free block as pool. The fields under **Custom fields** follow the tenant of the selected space; only spaces of the current tenant view are offered.

## Addresses

- **Web link:** in the dialog of an address (click the IP) choose **https** or **http** under “Web link next to the IP”, optionally with a port. A tag such as `https:8443` then appears next to the IP; clicking it opens `https://<IP>:8443/` in a new window (IPv6 automatically in square brackets). For several addresses at once: select rows › **Web link …**.
- **Delete addresses …** (right-click a network) removes address entries while the network stays: only empty entries (no hostname, MAC, description, custom fields), only entries with status “Free”, or all. Can be undone.
- After the MAC the **vendor** is shown (from the daily updated OUI list); “random/local” means a locally administered MAC, usually the private Wi-Fi address of a phone or laptop.
- **Searching a MAC** – in the tree search, “Search all columns” or the MAC column filter – works in any notation: `aa:bb:cc:dd:ee:ff`, `aa-bb-cc-dd-ee-ff`, `aabb.ccdd.eeff` or `aabbccddeeff`, also partially. The tree search also finds hostnames, descriptions and vendors and opens the address list of the matching network.
- **Status:** **used**, **DHCP**, **reserved** or **free**. “Free” means the entry stays (hostname, MAC, notes) but the address counts as free – shown in the grid as an empty box with a dot. An address without any entry is free as well. In reconciliation, **Mark as free** (not seen for a long time) sets this status; optionally automatically (integration settings), but only if the status came from reconciliation.
- **Add addresses:** all missing ones, a range from … to, or individual ones from a list. Preselected is “All addresses not yet registered” – changeable under Settings → “Add addresses: preselection”.
- **Usage grid:** uses the full width and is structured in logical blocks – one block per /28 (16 addresses), a larger gap at /26 boundaries. How many squares fit in a row depends on the width. The **fill** shows the status (green used, grey-blue DHCP, violet reserved, empty free), **outlines and patterns** are added on top and combine with it – e.g. green + hatched = used address in the DHCP pool, ochre outline on green = used address with a DHCP reservation. On the right of the legend, **? DHCP** opens a short explanation with sample squares: what fill, band and outline mean, typical combinations, why “used” does not mean “online” and why a reservation does not protect an IP. **DHCP display** (Settings → “Usage grid: DHCP display”): by default the **DHCP pool is a yellow band** below the squares and a **reservation an orange outline** – band + orange outline = reservation inside the pool. Alternatively as before: pool hatched, reservation with an ochre outline. Markers (the legend above the grid only lists those present in the network): **blue outline** = gateway, **ochre outline** = DHCP reservation, **hatched** = DHCP pool, **dark** = network/broadcast address of the network (not usable), **green corner top left** or **red corner bottom right** = network or broadcast address of every /28 block – the addresses that would be unusable if the network were split further. Hovering a square opens an info panel: address and status, hostname, MAC (with vendor), description, DNS, role in the network, gateway, DHCP pool or reservation, plus the /28 and /26 block with network, broadcast and host range and the role the address would have there.
- As long as a network has **no addresses**, the usage grid and the rows for network and broadcast address are left out – only “No addresses yet” is shown (the usage bar as well).
- **Usage in percent:** above the list a bar shows how much is used, DHCP, reserved and free (in % and count).
- **Address grid:** each box is an address; colour = status. The number of columns adapts to the screen width. Clicking a free box opens “Add address” with this address, clicking a used one edits it. The grid icon on the right above the list shows or hides it.
- **Network and broadcast address:** with IPv4 up to /30 they are normally not usable. They are still listed (locked). **Make usable …** (or edit the network → “Network and broadcast address usable”) turns them into normal addresses – e.g. for NAT pools. **/31** (point-to-point, RFC 3021) and **/32** always use all addresses.
- **Next free address** (right-click on a network) creates the first free address.
- Hostname, MAC and description are edited **directly in the row**, just like networks.

### Reachability and DNS

- **Check reachability** sends a ping and a DNS query (A and PTR) – **always from the Leitstand server**, not from your own PC.
- The result is shown in the column **Ping** (online/offline with response time); the reverse check (PTR) is shown in the **DNS name** column – if the PTR does not match the name it shows “PTR ≠”. The **PTR** filter (with/without name) narrows the list accordingly.
- **Ping network** pings all addresses of a network (up to /20). Responding addresses that are not in the plan or free there become **findings in reconciliation** (source “Ping”); optionally add them right away.
- **Ping …** (right-click an address) opens a continuous ping from the Leitstand server: latency over time (the last 120 packets), packet loss, min/avg/max and jitter; interval 1, 2 or 5 seconds, pause and reset. Every result is also shown in the **Ping** column; if the address answers, it counts as “last seen”.
- **Clean up …** (right-click, also for several selected addresses) makes an address free again without deleting it: status Free; host name, MAC, additional names, web link, device link, DHCP reservation, check results and origin are cleared; optionally also description, location and attributes. **Delete** removes the address from the plan entirely.
- **Where from and when:** the hints over host name, MAC, description, status, ping and “last seen” show the source (by hand, or integration and source) and when the value came in.

## Several rows at once

- Select rows with the **boxes on the left** (Shift+click selects a range).
- Directly below the column headers an **edit row** appears: each field sits exactly above its column. If it says “**Different values**”, the values stay unchanged while the field is empty. Whatever you enter applies to all selected rows – then **Apply** (or Enter).
- Fields whose column is hidden are under **More …** in the bar above. There you also find merge, check and delete.
- `-` clears a field for all. Placeholders number automatically:

| Placeholder | Result |
| --- | --- |
| `{n}` | running number 1, 2, 3 … |
| `{n+100}` | 101, 102, 103 … |
| `{o3}`, `{o4}` | third or fourth octet of the address |
| `{net}` | the network or address itself |

Example: VLAN ID `{o3}` on `10.0.8.0`, `10.0.9.0`, `10.0.10.0` gives 8, 9, 10.

## Tables: filter, sort, page

- **Column filters:** below each column header there is a filter field for that column only. Several column filters apply together (and). `text` = contains, `=text` = exact, `!text` = does not contain, `-` = empty, `*` = not empty. Esc clears the field. In the **Status** column you tick several values, e.g. used + reserved without DHCP.
- **Filter:** above every larger table there is a filter row – text (searches all columns), status buttons (e.g. only “Used”) and, for addresses, **ping** (online/offline/unchecked) and **DNS** (with/without name). Filters always apply to **all** entries, not just the visible page. “Select all” selects only the filtered rows – e.g. to change all used addresses that answer ping in one go.
- **Sort:** click a column header to sort ascending, again for descending, a third time to remove the sorting. Addresses and networks sort numerically (`10.0.0.9` before `10.0.0.10`), text naturally (`SW2` before `SW10`). Empty values always go last.
- **Pages:** very long lists are split into pages (default: up to 4,096 entries – a /20 – on one page). The limit is under **Settings**.
- **Column headers stay in place** while scrolling – so does the edit row for several rows. The **↑ ↓** buttons at the bottom right jump to the top or bottom.
- The **network** or **address** column is as wide as the longest address – nothing is cut off.

- Columns size to their content – nothing wraps or gets cut off. If space runs out, the view scrolls horizontally.
- **Selections with search:** long lists (location, zone, VLAN group, ASN, AD site, VRF, tenant) open with a search field – typing filters live (several words possible), ↑/↓ and Enter select, Esc closes. Also by keyboard: focus the field and just start typing.
- **Column width by hand:** drag the right edge of a column header. Content that is too long then ends with “…”, hovering shows the full text. If space is left on the right, the rightmost column fills it – the table always ends flush. **Double-click** the edge (or right-click → “Automatic width”) removes your own width again; “All widths automatic” applies to the whole table. For **all** tables at once: **Settings → “Reset all column widths”**; “Reset” in the column dialog resets order, visibility and widths of that table.
- **Column groups:** right-click a column header → “New group with this column …” or “Add to group …”, or “Manage groups …” (also in the column dialog). The columns of a group stand side by side, with the group name and **▾/▸** above to collapse and expand – like in Excel. Collapsed, a summary column shows the group's values briefly (full content on hover). Full-text search, column filters (also on the summary column) and sorting keep working. Groups and widths are remembered per table type in this browser.
- **Tree width:** drag the divider between tree and view; double-click fits it so that all names in the tree are readable. **Text size** for the tree (left) and the view (right) is set separately under Data → Settings.
## Copy and paste

- **Attributes (table):** click a row, **Ctrl+C**, click or select the target row(s), **Ctrl+V**. A window asks which fields to apply (e.g. only status and VLAN).
- **Structure (tree):** select a network in the tree, **Ctrl+C**, select a network of the same size, **Ctrl+V**. The whole subnet layout is transferred, optionally with all attributes and addresses (addresses are shifted accordingly).

## Inheritance: location, VLAN group, ASN, AD site, VRF

These assignments are **inherited**:

1. If a network has a value of its own, it applies – also to all subnets below.
2. If it has a **location**, VLAN group, ASN and AD site come from that location.
3. Otherwise whatever the next parent network has applies (its own value or its location).
4. Finally the space (Space → Edit).

So it is usually enough to set the **location** on the site network (e.g. the /20). Individual subnets **override** it where needed – either a single value (e.g. only the ASN) or the location.

- In the table **inherited** values are shown faded with **↑**, **overridden** ones coloured. Choosing “inherit” removes the own value again.
- The info fields show where a value comes from, e.g. “Madrid-HQ (from 10.0.0.0/20)”.
- In the tree the tags **Location / VLAN / ASN / Site / VRF** mark where a value starts or is overridden.
- Custom fields with “Inherit” work the same way.

## Locations

A location is a place with name, code, address and contact – and bundles **VLAN group, ASN and AD site**. A network then only gets “Location Madrid”, the three values follow automatically.

- The overview shows the first networks per location (default: 3, adjustable under **Settings → Networks per row in overviews**). **“+ … more”** opens all networks of the location as a list: search (network, name, VLAN, description, custom fields), filter by space and status, sort by column, a click jumps to the network. The same applies to zones, VRFs, AD sites, ASNs and VLAN groups.

Networks do not have to belong to a location. For each network (and each address) you choose:

| Choice | Meaning |
| --- | --- |
| **inherit** | like the parent network or the space |
| **one location** | applies to this network and everything below |
| **several locations …** | link network between locations or **anycast** address used at several locations |
| **no location (transit)** | deliberately assigned to no location, e.g. transit network to the provider – passes on no location values either |

- The “Locations” overview shows the assigned networks per location and how many networks it applies to; at the top also networks at several locations, transit networks and networks without any assignment.
- Anycast: open the address (click on it) → Location → “several locations …”.

## VRFs

- **Create VRF** with name, route distinguisher (e.g. `65000:10`) and route targets for import/export.
- Assign it in the network or space under **VRF** (inherited).
- **Overlaps:** networks from different spaces that overlap within the same VRF are counted and listed (click the number). “Global” means networks without VRF – this shows which spaces should really have their own VRF.

## Security zones

- Security zones are created in the **Zones** view: name, colour, level (e.g. untrusted, trusted, restricted) and description.
- A network belongs to **no zone or exactly one** – column “Zone” in the network table, the network dialog, the edit row or when splitting. Zones are **not** inherited.
- The table shows each zone's networks; at the top you see how many networks have no zone yet.
- When a zone is deleted, its networks no longer belong to a zone (can be undone).

## Custom fields

The **Attributes** view (also **Data → Attributes …**) manages additional fields, e.g. owner, ticket, cost centre. The table shows each field's type, scope, API key and **how often it has a value**.

- Type: text, number, date, **date + time** (YYYY-MM-DD HH:MM:SS) or choice (fixed values).
- **Several fields at once:** tick them on the left (all at the top). The bar above changes tenant, “applies to”, column and inheritance for all selected ones, clears or deletes them – fields with values including their values. Undoable in one step.
- Applies to networks, addresses or both – and globally or to one tenant (column **Tenant**). Fields created by an import belong to the tenant of the target space.
- **Inherit:** subnets and addresses take over the value as long as they have none of their own (faded with ↑).
- **Column visible / on demand:** visible fields appear as a table column by default, on-demand fields only via “Choose columns” (e.g. rarely used Micetro attributes).
- Custom fields appear as columns (can be shown/hidden), in the dialogs, in the edit row, when copying/pasting and in the search.
- **Clean up …** removes all values of a field; the field itself stays.
- **Delete:** a field that still has values somewhere cannot simply be deleted. It is only possible together with a full clean-up – type the field name to confirm. Everything can be undone.

## Templates and variables

A template is a fully planned network – with subnets and IP plan – that you apply to other networks of the same size.

1. Select a planned network → **Templates → Save as template**. The copy lives in the template space.
2. In the template replace texts with **variables**, e.g. hostname `<hostname>SW01RB`, VLAN ID `<vlan>` or `<vlan>+10`.
3. Select the target network → **Templates → Apply template**, fill in the variables (e.g. `hostname = ESMADES`, `vlan = 200`).

Result: hostname `ESMADESSW01RB`, VLANs 200 and 210.

- Every later change to the template or the variables applies **immediately to all linked networks**.
- Only fields the template fills in are controlled – your own entries in the target network stay.
- Besides variables, `{o3}`, `{o4}` (also `{o3+100}`) and `{net}` work.
- `{name}` inserts the name of the network the template is applied to, `{parent}` the name of the network above it. Example: target 10.168.0.0/20 is named “XXYYYZZ”, the template uses the name `{name}_LAN_NET` → `XXYYYZZ_LAN_NET`. If the name changes later, all subnets follow automatically. This also works as a variable value, e.g. `hostname = {name}`.
- A VLAN ID must end up between 1 and 4094, otherwise there is a note and the field stays empty.
- **Unlink** separates a network from the template (with or without the generated entries).

## VLANs

- **VLAN groups** (left) are separate VLAN ranges, e.g. per location or switch domain. The same ID may occur in several groups. Right-click a group: edit or delete.
- **Create VLANs** – individually or as a range: `100-110, 200`. The name may contain `{vid}`, e.g. `VLAN{vid}`.
- **Usage** shows how often and in which networks the VLAN ID is used; a click opens the network. Counted are networks whose (inherited) VLAN group matches; networks without a group count everywhere.
- If a VLAN ID is used in networks but not registered in their group, it appears at the bottom as **“not registered”** with a **Register** button.
- If the VLAN name in a network differs from the registered name, the number is highlighted in yellow.

The ASN view helps with backbone planning: which AS lies behind which, who peers with whom and **where traffic is filtered or routed**.

- **Create ASN** – as `65001`, `AS65001` or asdot `1.10`. The type (public, private, reserved) is detected.
- **Same number several times:** e.g. Cisco Meraki areas with the same ASN. Allowed – the entries are then distinguished by **name** and marked as “duplicate”.
- **Stages:** P (production), Q (quality assurance), D (development) – multi-select by clicking the letters, in the dialog, the list or the side panel. The **P Q D** buttons at the top show only ASNs of these stages.
- **Links:** **transit** = an AS lies behind an upstream (several upstreams possible), **peering** = equal level – an AS can have any number of peers (e.g. 123 with 234 and 345). Loops in the upstream chain are prevented.
- **Connect in the plan:** hover over an AS, drag from the **dot** at the bottom and drop it on another AS – or click the dot and then the target. Then choose the type (A behind B, B behind A or peering). Esc cancels.
- **Routing and filters:** click a link (or ✎ in the side panel) – protocol (eBGP, iBGP, static, OSPF), **routes learned** (full table, default only, partial table, customer routes) and **filters** in/out (prefix list, route map). The plan shows this as a label on the line, e.g. “eBGP · Default · ⛉” (⛉ = filter set).
- **List:** click the **Upstreams** or **Peers** column and enter AS numbers separated by commas, e.g. `3320, 1299`. Duplicate ASNs as `65100:Name`. Unknown numbers, duplicates without a name or links to itself are reported while typing.
- **Plan layout:** upstreams at the top, the ASNs behind them below. Peerings within a level stay together – two side by side, three or more as a triangle or polygon. Lines always route around other ASNs. **Drag** an AS by its box to move it (saved for everyone, undoable); **Auto-arrange** resets moved ASNs.
- **Search:** in the plan the search field highlights matching ASNs (Enter selects the first match); in the list the filter row filters.
- **Click** an AS to see its upstreams, the ASNs behind it, peers (with routing/filters) and assigned networks on the right. **Double-click** edits the AS.
- Networks get their ASN in the network or space (see “Inheritance”).

## AD sites

- **Create AD site** – name as in Active Directory (letters, digits, hyphen), plus description and location.
- Assign it in the network or space under **AD site** – subnets inherit (see “Inheritance”).
- The table shows the assigned networks per site and how many networks it applies to in total. At the top you see how many networks still have **no site**.
- **PowerShell …** creates a script that creates or updates the subnets in AD (`New-/Set-ADReplicationSubnet`). Exported is the network where a site begins – AD itself picks the most specific subnet. The sites must already exist in AD.

## Devices

Under **Infrastructure › CMDB** (configuration management database; every entry is a configuration item, CI, in ITIL terms). A device (e.g. “Benjamin's iPhone”) has a **unique name** within the space, a type, an owner, one or more **MACs** (e.g. one per Wi-Fi) and **location, vendor, model and serial number**. All addresses of the device carry its name as host name and thus as DNS name – in whatever network.

- **Infrastructure, end devices, all:** the switch above the list separates by type. Infrastructure is network devices, servers, VMs/containers, cameras and printers; end devices are phones, tablets, laptops, PCs, TVs and smart home. Devices without a type are under “All”.
- **Health dot:** a dot in front of the name shows the health from monitoring (green OK, yellow warning, red critical, dashed unknown, empty circle not monitored). It always appears for infrastructure devices, for end devices only when they are monitored.
- **Lifecycle (status):** *in operation*, *stock* or *retired* (in ITIL terms the lifecycle of a CI). Stock and retired raise no alerts – the probes' device tests keep running silently too. When **retiring**, Leitstand asks what happens to the linked tests: **keep** (keep measuring, without alerts), **pause** or **delete**; this is a single undo step. Retiring also marks the rack item as retired (port alerts stop), back in operation reverses that. Retired devices are hidden (“show retired”).
- **No longer reported:** if a device is linked to a monitoring source and the source has not reported it for more than 7 days (e.g. AP removed from UniFi), it appears at the top under “No longer reported – please decide”: **Retire**, **To stock**, **Keep** (until it is reported again) or **Delete**. Nothing is deleted automatically; the number shows on the “Infrastructure” area. Everything can be undone.
- **Edit several devices together:** tick devices on the left → **Edit …** in the bar – location, kind, status, owner, description, vendor, model and “DNS follows the IP” for all at once (e.g. assign four devices taken over from Home Assistant to the Home location). Fields with different values are marked red and list the values with their count; left unchanged, each device keeps its value. Every change has **Reset**, saving is one undo step.
- **Many devices at once:** tick devices on the left → **Set up monitoring …** in the bar → one device profile for all (e.g. “Reachability only” for Shellys). The address comes from the CMDB per device, the probe from the device's location (or a chosen one).
- **Monitoring** (in the *Edit* dialog): shows the probes' **device tests** that belong to this device, with their state. **Set up monitoring …** creates them from a **device profile** (see *Monitoring › Devices*), **Link existing test …** attaches an existing test (tests on an address of the device come first, marked ★), **Unlink** turns it back into a standalone service test.

The device is the **one master record**: the same entry is chosen in the rack item (the rack then shows where it is mounted), linked with device monitoring (then there is state and ports) and measured by the probes' device tests. Addresses are not required – a device may be in the CMDB without any IP. If the location on the device is empty, the rack's applies, otherwise the default of the monitoring source.

- **Create:** "Create device …", from the **suggestions** (addresses with the same name or MAC), or select addresses in IPAM › **To device …**. The addresses' MACs are added to the device.
- **Automatic assignment:** If a MAC of the device appears on another address (sync or manual), the address immediately belongs to the device and gets its name.
- **Rename only on the device:** In IPAM the host name shows a device chip and is locked. Renaming the device changes all addresses (DNS follows). **Detach from device** frees the address again; the name stays.
- **Free old addresses:** If the device has not been seen on a **dynamic** address for the grace period (default 24 hours, 1 hour – 30 days) but more recently elsewhere (same IP family), the old address is freed; its DNS record goes too. Only addresses assigned to a **device** whose status is DHCP or comes from reconciliation are freed; **reservations**, network gateways, manually maintained and never-observed addresses always stay (the same MAC alone is not enough – routers and servers often have the same MAC in several VLANs). "Clean up now" shows what is due. Everything is in the time machine and the accounting log and can be undone.
- **Leftovers on free addresses:** if a dynamic address is already free (lease expired) but still carries a MAC, name or device, and the device has meanwhile been seen on another address, the Leitstand removes these leftovers right away – even without clean-up switched on.
- **Phones:** set "Private Wi-Fi address" to **"Fixed"** for your own Wi-Fis, otherwise the MAC changes.
- **Tenants:** devices belong to a space and therefore to its tenant. You only see devices, suggestions and clean-ups of spaces you may read, following the tenant selection at the top. Creating, assigning, detaching and the clean-up grace period (per space) need write access to the space. A MAC is only matched within the same space – never across tenants. Template spaces have no devices.

## Reconciliation: OPNsense, UniFi, Proxmox, DNS, Ping

The network plan is **leading**. Integrations show what is really going on in the network and check whether the target systems match the plan. Queries run **from the Leitstand server**, not from the browser. The findings of each integration are grouped by task:

| Task | Findings | Action |
|---|---|---|
| **Discover** | in use, not in the plan · network missing in the plan · seen, but no matching network | into the plan / leave as is |
| **Enrich** | MAC/host name missing · free in the plan, but in use (only if reported in the last fetch) · device now has another IP · not seen for a long time | into the plan / leave as is |
| **Check** | MAC/host name differs · network VLAN/gateway · different prefix · reservation only in the target system / missing there / different MAC · device does not use its reservation · name and fixed IP in UniFi | into the plan, write to the target system (UniFi) / leave as is |

- **The newest observation wins:** if several sources report a value, the most recent counts (ARP from 2 minutes ago beats a lease from yesterday).
- **Values entered by hand** are never replaced automatically – only on click. If a value comes from an older observation, the source column shows “older: …”, otherwise “by hand”.
- **Leave as is** hides a finding (show it again with “Show “Leave as is””). Several at once via the checkboxes.
- Every takeover – automatic ones too – is its own entry in the undo history and in the accounting log.

### Setup

1. **Reconciliation → Integrations → Connect OPNsense/UniFi/DNS …**
2. Enter the credentials; **Test connection** shows per source whether and how much is delivered. Credentials are stored encrypted and never sent to the browser.
3. Choose the space and set **mode** and **interval** per source:

| Mode | What happens |
|---|---|
| **Off** | not queried |
| **Observe** | reports findings, changes nothing |
| **Automatic** | additionally takes over what is safe: new addresses and networks, missing MAC/host names, moved leases; existing values only if they come from an older observation |

- **Interval:** manual only, every 30 seconds up to daily. The view refreshes itself as soon as something changed.
- The target system is **never written automatically**, only on click.

### OPNsense

| Source | Content |
| --- | --- |
| DHCP leases | Dnsmasq, Kea or ISC – whatever runs on the firewall |
| ARP table / NDP table | IPv4 or IPv6 devices the firewall talked to |
| DHCP reservations | Kea reservations or Dnsmasq hosts – compared with the reservations in the plan |
| Interface networks | networks, VLAN tags and gateways of the firewall interfaces |

The API user only needs read access. **Reservation missing in the target system** is only reported if the network plan does not manage Kea itself – otherwise DHCP › Open differences shows it.

### UniFi

The same integration also feeds **device monitoring** (switches, access points, gateways with ports, PoE, LLDP) – switch it on under *Monitoring › Devices › Sources …*. A self-hosted Network controller (e.g. in Docker) is detected via the classic login with a local user; the role “View only” is enough for reading.

Address of the UniFi console (e.g. `https://192.168.1.1`) and **API key** (UniFi OS → Settings → Control Plane → Integrations) – or a local user (without two-factor). Empty site = `default`.

| Source | Content |
| --- | --- |
| Connected clients | devices in LAN/Wi-Fi with name (alias), host name and MAC – shows “in use” |
| Fixed IPs | known clients with a fixed IP, even when offline |
| Networks | networks, VLANs and whether UniFi does DHCP there |

The findings **Name in UniFi missing/different** and **Fixed IP in UniFi missing/different** (group “Check”) always show where UniFi does not match the plan – if a device does not appear there, it is set up correctly in UniFi. With **“Allow writing names and fixed IPs from the network plan to UniFi”** (needs administrator rights) they get the button **Write to UniFi**: the name comes from the plan (for devices the device name), the fixed IP from the reservation in the plan – only in UniFi networks where UniFi does DHCP. **Fixed IP only in UniFi** can be taken into the plan as a reservation or removed in UniFi.

**Filters** (for every integration): **Only take over private addresses** ignores public IPs; **Ignore these networks/interfaces** skips whole UniFi networks or OPNsense interfaces.

### Proxmox VE

For **device monitoring**: hosts, VMs and LXC containers with state, CPU, RAM and uptime. Proxmox provides no addresses for reconciliation. Setup: in Proxmox under *Datacenter → Permissions → API Tokens* create your own user (e.g. `leitstand@pve`) with a token and give it the role **PVEAuditor** (read only, propagate on) at path `/`. In the network plan enter the address with port 8006, token ID (`user@realm!token`) and secret. No root access, no SSH. Without rights at path `/` Proxmox returns empty lists.

### DNS

One or two DNS servers (IP, optionally with port like `192.168.1.1:5353`). For every **registered** address of the space the name is looked up via reverse lookup (PTR). Options: **strip domain** and **capitalise first letter**. DNS only delivers host names – it creates no addresses and changes no status.

### Ping

The network plan creates the **Ping** integration per space itself. It is not queried: its observations come from **Ping network** and **Check reachability** (also from schedules). If an address answers that is not in the plan or free there, it shows up here as a finding.

### Dynamic DNS

Devices with **“DNS follows the current IP”** get A/AAAA and PTR only for the address where they were last seen (per IP family). The other addresses of the device drop out of the DNS plan and are removed on push – for zones set to “automatic” right after the next fetch. Without any observation all addresses stay in DNS.

### Origin and removal

- Next to host name, MAC and status a small badge (**DHCP**, **ARP**, **NDP**, **UniFi**, **Ping**, for networks **IF**) shows that the value comes from reconciliation – tooltip with date. Without a badge the value was entered by hand; if you change a value yourself, it counts as by hand.
- **Assign origin …** assigns values that match exactly what the sources currently report to their source – afterwards they follow its changes with “Automatic”.
- **Removing** an integration asks: **keep data** or **clean up** (remove addresses and networks it created and you did not change). Both can be undone.

### Schedules

**Reconciliation → Schedules** (or right-click a network → “Check regularly …”):

- **Check reachability:** ping and DNS for all registered addresses or selected networks.
- **Ping networks:** ping all addresses of selected networks – found ones become findings (Ping) or are optionally added right away.
- Interval from 15 minutes to weekly, run “Now” at any time. Keeps running on the server even when no browser is open.

## DHCP

**Sidebar:** scopes are shown as a tree – by **location** (like the network in IPAM) and **group**, collapsible (remembered); from 13 scopes on with a search field. The divider to the view can be dragged (double-click fits) – as in DNS, probes and reconcile.

View **DHCP** (top, next to “IPAM”). The network plan is the source of truth: scopes and reservations are maintained here and pushed to the DHCP server on demand – never automatically, always with a preview. Networks without a scope look as before.

### Dashboard

The DHCP view opens with the **dashboard** (top left; below it “Scopes” and, set apart, “Administration” with the servers and the ISC import):

- **Plan and sync:** scopes, current usage, scopes above the warning threshold, changes not yet pushed – a click opens the matching list.
- **Servers:** per DHCP server, whether Kea is running, open differences, last comparison and the firewall's CPU, memory and disk with history (every 5 minutes). For this the API user in OPNsense also needs the “Diagnostics” privileges (System, Activity); without them only these values stay empty.
- **Utilization:** the fullest scopes (highest peak of the last 24 h) – a click opens the scope with its history.
- **Leases and devices:** active leases, unknown devices (MAC neither on an address nor on a device in the plan), random MAC addresses, newly seen devices and reservations not seen for 30 days.

### Create a scope

- Right-click an IPv4 network → **Create DHCP scope …** (or “Create scope …” in the DHCP view).
- Name, gateway (from the network or its first address) and, as the pool, the largest free contiguous block are suggested – all adjustable.
- Multiple pools, DNS servers, domain, lease time, warning threshold and “full is normal” (small pools that are always full don't warn).
- Checked: gateway and pools inside the network, gateway not in a pool, no overlapping pools; warning if fixed addresses lie inside the pool.
- **DHCP server**: the server the scope is pushed to (or “plan only”).

In the network, a **DHCP box** shows pool, utilization (“37/101 · 37 % · peak 24 h 52 %”) and reservations; in the grid the pool is hatched and reserved addresses are outlined.

### Reservations

A reservation is a property of the address (IP + MAC + hostname), tag **RES** (orange) in the address list. Addresses in the DHCP pool carry the tag **POOL** (yellow) – the same colours as in the grid (frame and band).

- On hover **RES +** next to the address, right-click → **As DHCP reservation …**, selected rows → **Reserve …**, the “DHCP reservation” checkbox in the address dialog, or **Reserve** on a finding in Sync.
- Not possible without a MAC. The dialog offers: **this address** (the current IP), **to this address:** (enter the fixed IP yourself, checked against network, gateway and usage) and – if the IP is inside the dynamic pool – **move to a free address outside the pool** (the next free one, also for several at once).
- Warning for locally administered (random) MACs – phones/laptops often change them per Wi-Fi.
- Status “DHCP” stays for dynamic leases.

### Utilization

From the DHCP leases of the sync (OPNsense “DHCP leases”, e.g. every minute): current usage per pool plus the highest value per hour – kept for a year. Used means: dynamically leased addresses **plus reservations inside the pool** – a reserved address is blocked for other devices even while its device is off. Utilization, peaks and the warning threshold refer to this sum; the charts show the reserved share at the bottom in purple. Reservations outside the pool don't load the pool and are not counted. Overview with key figures, search, sortable columns (now, peak 24 h / 7 days / all-time, last 24 h as bars) and filters **Top 10**, **Above threshold**, **Not pushed** and **Exceptions**; the scopes are also listed in the left sidebar. In a scope, the **configuration** is at the top left (name, group, pool, size, gateway, DNS, domain, lease time with the firewall's default, warning threshold, server – click any value to change it), with the utilization (now and peaks) next to it. Below, across the full width, the last 15 days as one bar per hour (colored by the warning threshold; wheel zooms, drag pans, Shift+drag selects a range, double-click resets) and the last year as one bar per day – click a day to see it hourly above.

**Live ping:** In a scope, the reservations are pinged from the Leitstand server when it opens and every 30 seconds after that (columns “Reachable” and “Last seen” via DHCP/ARP/UniFi). The result is stored, so it also shows in the “Ping” column of the networks. The “Live ping” switch turns it off and on again (default: on, remembered per browser).

**Change several scopes together:** In the overview, tick scopes (header: all shown) and **Change together …**: set lease time, domain, DNS, warning threshold, server or group for all selected – only ticked fields change, one action, can be undone. **Groups** (e.g. “IoT”, “customers”) are set in the scope, in the scope dialog or together; they show up as filters in the overview and structure the scopes in the sidebar. To change the lease time of all IoT networks, for example: filter “Group IoT” → tick all → Change together.

### DHCP server (Kea on OPNsense)

- In the OPNsense integration (Sync → Settings) enable **Manage DHCP with Kea**. The API user needs write access to “Services: Kea DHCP” for this.
- The server appears on the left: comparison plan ↔ Kea. **Plan → server**: select creates/updates and **push** (Kea reloads afterwards). **Only on the server**: leave as is, import into the plan or delete on the server.
- Options (router, DNS, domain) come from the plan; automatic collection of firewall values is turned off for pushed scopes.
- **Interfaces are switched along:** Kea only hands out addresses on the interfaces selected in *Services › Kea DHCP › Kea DHCPv4 › General*. When pushing a new scope, the network plan adds the interface whose address lies in the scope's network (e.g. scope 192.168.20.0/24 → interface with 192.168.20.1/24). If a scope is deleted, it removes the interface again if no other scope remains there. Other interfaces are left as they are. If no interface lies in the network (e.g. a network behind a DHCP relay), assign it yourself – the message after pushing says so. Kea itself is not switched on if it is off on the firewall (ISC or Dnsmasq could still be running on the same interfaces); the message says that too. For this the API user additionally needs read access to “Status: Interfaces”.
- More DHCP servers (e.g. Microsoft DHCP) can be added later as separate drivers.

### Open differences

The network plan compares with the DHCP server in the background (every 5 minutes and shortly after every change). Open differences are shown by a **dot with a count** at “DHCP” at the top and at the server on the left. Open means: changed in the plan but not pushed yet, and things that exist only on the server and have not been decided. Deciding means: push, import into the plan, delete on the server or **leave as is (remember)** – after that it no longer counts; “left as is” can be set back to “open” at any time. If a pushed scope was changed directly on the firewall, it shows **differs**. With “push immediately” the network plan corrects such differences itself on the next change (it is the source of truth).

### Push immediately

In the OPNsense integration also enable **Push DHCP changes immediately**: every change to scopes and reservations (undo included) goes to the firewall a few seconds after saving, without a preview. A scope deleted in the plan is deleted on Kea too; scopes that exist only on the firewall are left alone. Result and errors are shown in the server view.

### Device now has a different IP

A MAC belongs to one IP per network. If a device changed its address (e.g. after a new reservation), the sync reports the old entry as **Device now has a different IP**. What counts is the address the device is currently seen at – a reservation before ARP before the newest lease. **Clean up** frees the old entry (without MAC/hostname) or deletes it if the sync created it. This happens automatically when the source is set to “Add new”, the old entry comes from the sync (e.g. status DHCP) and the new reservation is already in use. The old lease does not recreate the entry afterwards.

### From ISC DHCPv4 to Kea

1. **DHCP → Import from OPNsense (ISC)**: select the unencrypted config.xml (System › Configuration › Backups). The browser reads only the DHCP parts and sends only those – the file is not stored, passwords and certificates never leave the browser.
2. Check the preview and import: scopes and static mappings (as reservations), optionally create missing networks. Can be undone.
3. Push interface by interface at the server.
4. In OPNsense turn ISC off and Kea on per interface. Once everything runs, remove the ISC plugin.

## DNS (BIND9)

Two DNS servers of your own (BIND9, each in an LXC container on Proxmox), fully managed by the network plan. **ns1** is the primary – that is where the network plan writes. **ns2** is the secondary and takes over zones and records from ns1 automatically (catalog zone, NOTIFY, zone transfer with TSIG). The network plan only talks to the **Leitstand DNS agent** in the container (HTTPS, port 9053, token and pinned certificate) – Leitstand does not need to reach port 53.

### Setup

**DNS › Setup** guides you step by step: install – **way A** directly from Leitstand (enter values, “Create commands”, paste one command each into the Proxmox shell; the servers then register themselves) or **way B** manually (download the files, copy them to the host, `bash ns-install.sh --role primary` or `--role secondary`) → connect ns1 and ns2 with agent URL, token and fingerprint → set the name servers (e.g. ns1.my.home 192.168.5.53, ns2.my.home 192.168.5.54) → forwarders (e.g. Pi-hole) → domains → create zones → optionally import existing zone files → check and push. Completed steps are ticked. **DNS › Guide** describes everything in detail: both ways to install, showing credentials, lost token, new certificate, the ns-xfer key, updating the agent, backup, reinstallation, moving and troubleshooting.

### Domains and names

- **Inheritance:** space → network (also applies to all subnets) → address; the most specific entry wins. E.g. `my.home` on the space, `k8s.my.home` on the network 192.168.13.0/24, a completely different domain on a single address. `-` means: no DNS records from here on.
- **Name:** hostname + domain, e.g. `nas` → `nas.my.home`. Capitals, umlauts and spaces are adjusted (“Mein PC” → `mein-pc`). A hostname with a trailing dot is already complete.
- **Additional names** (edit address or column “Additional names”): become CNAMEs pointing to the address's name, e.g. `portainer, kestra` on docker1.
- The **DNS name** column shows the state: ✓ in DNS like this, ○ (brown ring) not pushed yet – push in reconciliation, ✓ dimmed: in DNS, only the TTL differs, ! error (see check), – no zone or status “Free” (free addresses get no DNS record), ? not compared yet. If only one part is missing (e.g. the PTR), the hint says so. The column header shows the legend too. You can also push right here: **↑** in the row (appears on hover) or **Push DNS** for selected addresses – this writes A/AAAA, PTR and additional names of these addresses. If an address no longer gets a record (status “Free”, host name removed) but one is still in DNS, the column shows **! still in DNS** – **✕** removes it (also via “Push DNS” for selected ones). **Push on demand or automatically** is set in reconciliation for all zones; per zone (open the zone) you can deviate: “like server”, “on demand” or “automatic”. **+N** next to the name: that many other names point to this address – additional names (CNAME), free records (CNAME to the name or A/AAAA with the IP) and records that exist only on the server; the hint lists them. After “Check”, a note like `→ 192.168.5.2` shows when the name resolves to another IP via the chosen DNS server (e.g. because of a wildcard record).
- **Name resolution** (settings or DNS › Overview): which DNS server “Check reachability” and “Ping network” use – container DNS, own ns1/ns2 or entered IPs (also `IP:port`).
- Every address with a hostname gets an **A/AAAA** record and – if the reverse zone exists – a **PTR**. The **DNS name** column in the address table shows the name as it is in DNS; the **DNS domain** column in the network table (can be shown) the domain per network.

### Queries and filter (like Pi-hole)

- **Query log:** time range as in the dashboard (default: last 7 days, custom ranges, shift, live). For evaluations over hours and days the Leitstand pre-sums the queries per hour – 7 days load in a fraction of the time (on the first start after the update this is summed in the background). Automatic refresh only redraws the parts that changed.

- **DNS › Filter:** block lists (ads, trackers, malicious sites) directly in ns1/ns2 – no Pi-hole needed. Suggested lists (StevenBlack, HaGeZi, OISD) or your own addresses (hosts format, plain domain lists or Adblock `||name^`). Blocked names answer “does not exist” (NXDOMAIN, recommended) or 0.0.0.0. Plus an **own block list**, **always allowed** (applies before all lists) and **clients without filter** (IPs/networks). Each server loads the lists itself (daily or as set; needs internet access from the container). “Why blocked?” shows which list blocks a name. **Pause** for 10, 30 or 60 minutes (Filter or Query log › Blocked) – afterwards ns1/ns2 turn the filter back on by themselves, even if Leitstand is not running. Technically: BIND Response Policy Zones (RPZ).
- **DNS › Filter › Exceptions:** *Always allowed*, *Own blocklist* and *Clients without filter* as tables with search, a comment per entry, date and hits of the last 24 hours; tick several and remove them, "Several …" to paste whole lists. For clients it shows what the network plan knows about the IP (hostname, FQDN, device). Clients can be unfiltered **for a while** (30 minutes to 24 hours); afterwards Leitstand filters them again. Changes take effect immediately.
- **DNS › Client profile:** for one IP all names asked with count, types and state – *blocked*, *would be blocked* (on a list, but let through because the client is currently unfiltered) or *allowed* – and per name "allow" or "block". **Learning mode**, e.g. when Alexa on a Sonos stops working with the filter: unfilter the client for 30 minutes, use Alexa, then allow exactly the names under "would be blocked" that the device needs, and "Filter again". Note: a name is allowed for all clients – BIND with RPZ cannot express exceptions for single clients.
- **Query log › Recent queries:** search by name and client IP with Enter (no loading while typing). Right-click on client, name or type opens a menu: show only this client/name/type, client profile, always allow, block, client without filter (learning mode). The rankings under "Top DNS" and "Blocked" have the same menu.
- **DNS › Query log** with three tabs: **Top DNS** (figures, history, types as a bar, rankings of clients, names and blocks), **Blocked** (history per blocked name, blocked names, devices with the most blocks) and **Latest queries** (allowed green, blocked red; filter by name, answer and several types – remembered; searching starts after a short typing pause or with Enter). In Top DNS and Blocked, clicking a client or name narrows the whole page to it (focus, ✕ clears it); on hover: **List** (in “Latest queries”), **hide** (take a client out of the statistics, e.g. Leitstand itself – remembered per browser), allow or block names. **Hide reverse lookups (PTR)** shows what devices really ask for. First turn on “Record queries” under Filter (personal data – retention 1–90 days, default 7). Query log and filter are only visible to administrators with global write access, because they show queries of all tenants.
- **Requirement:** devices use ns1/ns2 as DNS server (e.g. via DHCP option “DNS server”), and ns1/ns2 may resolve for their networks (Server › Settings › “Recursion allowed for”). Large lists need memory (about 400 bytes per entry, briefly twice during a reload): up to 200,000 names 2 GB, above that 3 GB per container. The filter shows the estimated need per server and, per list, how many names are **only in this one** – lists with very few own names add little but cost memory. If memory is not enough, the server keeps the old list and reports “not enough memory”. The cache is limited to 256 MB (Server › Settings › Memory).
- **Fallback IP for unknown names** (e.g. everything under my.home that does not exist, to the reverse proxy): add a free record `*` type A with the IP in the zone.

### Zones and free records

- Create and delete **zones** (forward like `my.home`, reverse like `1.168.192.in-addr.arpa`). Suggestions come from your domains and the networks with addresses. Subzones (k8s.my.home in my.home) are delegated automatically. ns2 picks up new zones by itself.
- The zone shows all records with origin (address, additional name, free record, delegation, server) and state (pushed, new, TTL differs, will be deleted, only on the server, error).
- **Free records** for everything without an address: MX, TXT (SPF, DKIM), SRV, CAA, wildcards (`*`), NS delegations … Name relative to the zone (`@` = the zone itself).

### Zones and tenants

Every zone belongs to a **tenant** or is **global** (Zone › Settings › Tenant; only administrators with global write access set this).

- **Seeing:** a tenant's zones and their records are only visible to users with rights in that tenant; global zones to everyone who may read global entries. Zones, reconciliation and the DNS states in the IP list follow the tenant selection at the top.
- **Maintaining and pushing:** whoever may write in the tenant creates free records, sets TTL, note and “Push” of the zone and pushes its changes – in reconciliation or with “Push DNS” directly from the IP list. Records in zones of other tenants are left alone and reported.
- **New reverse zones** get the tenant of the addresses whose PTR falls into them – if all belong to the same tenant, otherwise they stay global. The suggestion is shown in the dialog and can be changed.
- **Infrastructure stays global:** servers, setup, creating and deleting zones, “managed”, importing zone files, taking over or ignoring “only on the server”, query log and filter.
- Every change appears in the accounting log under the zone's tenant.

### Check

Shows dependencies and contradictions before anything is pushed: CNAME next to other records, several CNAMEs, CNAME on the zone, targets (CNAME/MX/SRV/NS) without a record or pointing to a CNAME, names without a zone, addresses without a reverse zone, duplicate names and PTRs, several SPF records, adjusted hostnames. **Errors** block the affected records, warnings and notes do not. Where it fits there is a “Create zone” button.

### Reconciliation and pushing

- **Plan → server:** new, changed (also TTL) and no longer needed records, with preview. Only records Leitstand created itself are deleted, or ones replaced by a name/type the plan manages (e.g. an old CNAME where there is now an address).
- **Only on the server:** leave as is (remembered), take into the plan (A records become addresses with hostname, CNAMEs additional names, the rest free records) or delete.
- **Push immediately** (Server › Connection): changes in the network plan go to ns1 a few seconds after saving – without preview; only what Leitstand created is deleted.
- The badge on the **DNS** tab shows the open differences.

### Import zone files

Upload existing zone files (BIND format). Every record is classified (hostname on the address, additional name, free record, not needed) and checked – e.g. zone twice in the name (dot forgotten: `wlan2.my.home.my.home` → corrected), outdated IP (hostname is in the plan with another address), duplicate PTRs, NS without address, very long TTL, unusual serial number. Decide per row, then import. Missing zones are created; pushing happens afterwards in reconciliation. Undo with Ctrl+Z.

### Servers

- **Status:** BIND running, version, zones with serial number, check configuration (named-checkconf). The overview compares the serial numbers of ns1 and ns2 per zone.
- **Settings** (explained per field): forwarders, forwarders only, **conditional forwarding** (domain → DNS server, mode “only these” or “these first”), recursion, who may query, DNSSEC validation, name servers of the zones (applied to all zones immediately), default TTL, SOA values.
- **Statistics:** queries, answered, NXDOMAIN, errors/refused, history over 24 h / 3 / 7 days, queries by type and per zone. Leitstand reads the counters every 5 minutes.
- **Backup:** back up now, automatically (daily, keep 14 …), download, restore (from the list or as a file). The current state is backed up before restoring; if the check fails, the server returns by itself.
- **DNS tool** (*DNS › DNS tool*): enter a name or IP, choose the type and one or more servers (ns1, ns2, Leitstand's DNS, Cloudflare, Quad9, Google or your own IP[:port]) – optionally request DNSSEC, no recursion, DNSSEC check off (CD), TCP, and ask from a probe. Result: analysis (response code explained, servers compared, filter block, own zone with Leitstand's expected records, wildcard and search domain trap, DNSSEC/Extended DNS Errors, addresses in the network plan, TTL), a table per server and output like dig including the matching dig command. An IP is automatically looked up in reverse (PTR).
- **Query log › Latest queries:** the **Reason** column shows for blocked names which list (or your own block list) blocks them now.
- **Filter › Block lists:** name and **description** of each list editable right in the table; “enable all / disable all” or the box at the top switches all lists (takes effect after “Save”). The description also appears in “Reason”, in “Why blocked?” and in the DNS tool.
- **Probes › Tests on this probe:** grouped by layer (L3 network, L4 transport – connection setup of the services from “Measure layers”, L7 network services, L7 web and API, devices/SNMP) or as one list.
- **Query log › Blocked:** the history shows the 15 most frequent blocked names in colour. Clicking a name in the legend hides it (several possible, “show all”); clicking a column shows only the names and devices of that interval below.
- **Proxy names** (*DNS › Proxy names*): one name per service behind Nginx Proxy Manager instead of a wildcard – as a CNAME to the proxy name (e.g. `npm.my.home`, its A record is created too) or as an A record. With access to Nginx Proxy Manager (e-mail and password, encrypted), Leitstand reads its proxy hosts and shows per name: in DNS, missing, used otherwise (e.g. from the network plan), left over. “Create all missing”, replace or delete single records; optionally Leitstand creates new names every 5 minutes by itself (nothing is ever deleted automatically). A remaining wildcard record is shown and can be deleted afterwards.
- **Connection:** agent URL, token, fingerprint, spaces and domains, push immediately, remove server. **Update agent** at the push of a button (from agent 1.1; from 1.0 once `bash ns-update.sh 101 102` on the Proxmox host) – the button shows while the update is running. Under *Setup › Agent* you can switch on **automatic updates** (default: on): after a Leitstand update, Leitstand installs the new agent itself, ns2 first, then ns1; BIND keeps running. From agent 1.6 an agent whose new version does not start returns to the previous one by itself.

### Frequently asked questions

- **nslookup shows “Server: UnKnown”:** Windows nslookup first looks up the DNS server's own name via PTR. Fix: add 192.168.5.53 = ns1 and 192.168.5.54 = ns2 (status “Used”) in IPAM, create the reverse zone (e.g. 5.168.192.in-addr.arpa) and push.
- **nslookup orf.at returns an internal IP (e.g. the reverse proxy):** Windows nslookup first appends the DNS suffix (asks `orf.at.my.home`), and a wildcard record `*` in my.home answers every unknown name. `ping` and programs ask correctly. `nslookup orf.at.` (trailing dot) shows the real answer. Cleaner than a wildcard: give every service behind the proxy its own name (proxy address › additional names).
- **DNS name still shows “PTR ≠” or “not resolvable” although it matches:** it is rechecked on “Check”, after pushing and when name resolution changes.
- **Pi-hole only sees 192.168.5.53 as client:** devices already ask ns1, and ns1 forwards to Pi-hole. Who asks what is now shown in DNS › Query log. Once the filters in Leitstand fit, switch the forwarder (DNS › Setup › forwarding) to the upstream – then Pi-hole can go.
- **Pi-hole log with a “Reply” column:** BIND only logs the question; response time and upstream are not in the query log.

## Probes (measuring points)

View **Monitoring › Probes** (synthetic monitoring). Next to each test name the **?** explains what the test does, what its values mean, what good and bad histories look like and what a bad value means for users. The alarm list under *Alarms* also contains the alarms of **device monitoring**. A probe is a small LXC or machine at a site running the Leitstand probe agent. It measures from there and reports to Leitstand – the probe always opens the connection (HTTPS, outbound). Measurements stay on the probe until Leitstand has confirmed them; it catches up on outages of the line or of Leitstand by itself.

- **Setup › Create probe …:** name, tenant, site → command with a one-time code (24 hours, one setup) for the Proxmox host (creates an LXC) or directly for a Debian/Ubuntu machine – or as a Docker container (`ghcr.io/blugger77/leitstand-probe`, e.g. on an Opengear Operations Manager or NAS; with `--network host`, key and buffer in the volume `/data`). Afterwards the probe has its own key; Leitstand only stores its hash.
- **Dashboard:** probes with state (reporting, CPU, memory, disk, measurements not transferred yet), public address and provider, problems (last result error or warning), overview per site and per site group.
- **Probe:** position in the network (internal addresses, gateway, DNS servers, public address, NAT, provider, location), state with history, all tests with last value and history (marks at the bottom = failures). Ping also shows the loss, HTTP the time to first byte, traceroute the hops and path changes.
- **Time zone of a location:** in the "Locations" table click the cell in the "Time zone" column (or right-click → "Time zone …", or in the "Edit" dialog). Either pick a time zone from the list (e.g. Europe/Vienna) or enter the address and press **"Determine from address"**. Only the address is sent to the address service (default: OpenStreetMap Nominatim); Leitstand determines the time zone for the coordinates itself. If matches fall into several time zones, you choose one. Empty = Leitstand's time zone. Own Nominatim server: environment variable `GEOCODER_URL`; turn off entirely: `GEOCODER=off`.
- **Time zone in the whole network plan:** the globe button in the top bar (shows the abbreviation, e.g. CET) sets for all areas how times appear: **local time** – for a probe that of its location, otherwise (DNS, DHCP, networks, log, time machine, sync) that of Leitstand –, **browser** or **UTC**. Times carry their abbreviation, columns like "Time (UTC)" name the zone; axes, day boundaries and daily peaks (DHCP year) follow it.
- **Time zones:** everything is stored in UTC. Each location can have a time zone (*Locations* › edit location, e.g. `America/New_York`); without one, Leitstand's time zone applies (*Probes › Setup*). In the time picker you choose the display: **Location** (local time of the probe – default; in views with several probes the browser time), **Browser** or **UTC**. Every time carries its abbreviation (CET, EST, UTC …), the tooltip also shows your own time ("your time") or the one on site. Today, yesterday, week, month, year, the axes and day boundaries follow the chosen zone. Daily values and baseline ("Monday 9 am") are always computed in the time zone of the probe's location; if it changes, Leitstand recomputes the days that still have hourly values (a bit over a year).
- **Clock:** the time zone of the machines themselves does not matter – what matters is that their clocks are right via NTP. If a probe is not synchronised or differs by 2 s or more from Leitstand, the probe's clock box and the dashboard under "Problems" say so. If all synchronised probes differ the same way, Leitstand's own clock is probably wrong – the dashboard says that too.
- **Column widths:** the tables of probes, tests and test packages measure their columns once from the content and then keep the widths – the same for all probes and tests, they no longer jump on refresh or when a row is expanded. Dragging the right edge of a column header changes the width, double-click measures the column again.
- **Time range of the histories:** a button opens the picker: the last 15 minutes up to 1 year, a custom duration (`90m`, `4h`, `3d`, `2w`), from – to with date and time, or a specific day or week. Only ranges with measurements are offered – "everything since …" goes back to the oldest value. ‹ and › move one window width earlier or later, the magnifier doubles the range, the arrow next to it returns to the previous range. Dragging across a chart with the mouse zooms in. **Live** follows the current time. The range applies to all charts and is remembered. If it spans a change of day, a line at midnight separates the days and the weekday with date is shown at the top of each day. The ruler icon shows or hides the time axis under every chart (otherwise only at the top). The speech bubble icon optionally shows the tooltips in all charts at once: full in the chart under the mouse, compact with the values in the others. By default there is one tooltip, only in the chart under the mouse. Both switches are remembered. When zoomed in, the time axis shows fine lines per minute, deeper per 30 or 15 seconds; the points sit exactly at the time of the measurement.
- **Using the charts:** clicking a legend entry hides and shows the line (scale and tooltip follow), hovering the entry highlights it. The line button switches the line shape: angular, curved (never overshoots the maximum or minimum) or stepped (each value holds until the next measurement) – remembered. Solid lines are always measurements, dashed lines trend and normal value (baseline), dotted lines the forecast. Clicking into a chart pins the time line: it opens into a "gate" over exactly the section the tooltip values come from, the centre stays marked by a fine line. The gate opens equally far to the left and right (yellow) and can be switched off with the button with the two arrows – then only the line with the points remains. **Dragging** with the mouse (hand) moves the time range left or right – all charts follow, never beyond “now”. Holding **Shift** while dragging a range zooms in. The utilisation of an interface is shown in two flat charts – inbound and outbound – always up to 100 %, one bar per section, yellow from warning, red from error.
- **Combining:** a point in the chart combines as few measurements as possible – at most about 400 points per range, never finer than the test interval (from 15 s). With a test every 15 s you see every single measurement in the last hour, and 5-minute sections over 24 hours. The line shows per section either the **average (Ø)**, the **maximum (Max)** or the **95 % value (P95)**; the faint band behind it spans minimum to maximum, so short spikes are not lost. A section with a failure stays marked. The figures above (successful, average, 95 %, best and worst value) are computed by Leitstand from all single measurements in the range, not from the points. Beyond the retention of single values (default 14 days) only hourly values exist (a bit over a year), after that daily values (default 10 years, adjustable under setup): average, min and max are exact, a 95 % value is not available then. Long ranges are combined by calendar – per day, per week (from Monday) or per month; the axis then shows months and years, with month or year names at the top. The time picker offers "Month" and "Year" as well as 6 months up to 5 years for this.
- **Alarms (test):** switched off, the test keeps measuring and recording (history, alarm list muted) but does not turn the device yellow or red – e.g. a ping to a smoke detector that only answers from time to time. Marked with a crossed-out bell in the list; also via “edit together”.
- **Tests:** ping (round-trip time, loss, jitter), DNS (response time of a specific server – the probe asks it directly, without its own cache; “measure without cache” asks a random name so the server really has to resolve), HTTP (DNS, connect, TLS, first byte, total, status, certificate), traceroute, **SNMP** (throughput, utilisation, errors per interface of router/firewall/switch – credentials encrypted, never in the browser), **probe to probe** (round-trip time, loss, jitter between two probes over UDP 8862, signed packets only) and **speed test** (download, upload, latency; loads the line – measure rarely). Assign to probes, sites, site groups or all probes; thresholds for warning and error (speed test: falling below).
- **Network services:** **NTP** (response time, offset, stratum), **DHCP** (offer in the probe's network, reports foreign DHCP servers), **LDAP** (bind and search, also Active Directory; LDAPS/StartTLS), **RADIUS** (login with a test user, PAP) and **SMTP** (greeting, STARTTLS, certificate, optional login – no mail is sent). Passwords and shared secrets are stored encrypted and never shown in the browser.
- **Test packages:** group several tests into a package (tick them under Tests › “Save as test package” or “Add tests” in the package – the package refers to the tests; they keep their own assignment and also run wherever the package is assigned; a test can be in several packages) and assign the package to probes, locations or location groups in one step; all tests of the package then run there. Each probe fills in the placeholders `{gateway}`, `{dns1}`, `{dns2}` itself (e.g. ping its own gateway). “Take out” only removes the reference.
- **Baseline:** tests can additionally be checked against the **normal value for the hour** (median, 95 %, spread from past measurements) – rolling over the last 14 days (default) or against a fixed snapshot (24 hours, 7 days, custom period), against the own probe or a reference probe, deviation as a multiple of the spread (default 3 / 5) or in percent. Set it in the test or threshold profile under "Baseline", view it and set a snapshot in the history with "Baseline …". Shown in the history as a light band with a dashed line.
- **Full guide:** *Probes › Guide* explains the whole area – tests, layers, charts, thresholds, baseline, KPIs, data retention, operation and troubleshooting.
- **Layers:** For DNS, HTTP, NTP, LDAP, RADIUS and SMTP the probe additionally pings the local gateway and the target (L3) and times the TCP connection (L4). A strip shows per layer when it was reachable; below it the time breakdown stacked (e.g. DNS, TCP, TLS, first byte, transfer) or as lines per layer. On failure it says which layer is failing.
- **By OSI layer:** templates and a probe's tests are stacked like the OSI model – L7 (application) on top, L4 (port check TCP/UDP) below, L3 (ping, traceroute, probe to probe) at the bottom. A test sits in the highest layer it checks. In a test's history the time breakdown is on top (stacked, graded colours), below it the layers from L7 at the top to the gateway at the bottom. Icons are now served by Leitstand itself (no CDN needed).
- **Compare with utilisation:** in a test's history show the utilisation of an SNMP interface behind it – shows whether bad values coincide with a full line. The dashboard shows under **Links** the most utilised interface per device.
- **API tests:** read values from a device's JSON or XML response (e.g. containers in Portainer, nodes in Proxmox). Pick a template or define it yourself, choose the authentication (header, bearer, basic, URL) and enter the key (stored encrypted). “Fetch response from the probe” queries the device once via the probe and shows the response as a tree – a click creates a value. Paths: `data.cpu`, `[0]`, `[*]`, `[?status=online]`; XML with `@attribute` and `#text`. Per value: number, counter (per second) or text, aggregate (sum, average, count …), factor, unit, divided by, thresholds.
- **Measurement profiles:** ready-made queries for a device type – API (Portainer, Proxmox VE, OPNsense, Home Assistant) and SNMP (Cisco, Palo Alto, net-snmp/OPNsense with CPU, memory, sessions and number of routes, **Synology DSM** with system status, power supply, fan, temperature, status and temperature of the disks, storage pool status, free storage, CPU, RAM and available DSM update). For Synology enable SNMP in DSM under *Control Panel › Terminal & SNMP › SNMP*, preferably **SNMPv3** with a dedicated user (read-only); you enter the credentials during setup. Each value belongs to a **health dimension** (resources, interfaces, function …); this decides where it counts in a device's health. Copy the built-in ones or create your own; changes apply to all tests using the profile. The route count has no threshold out of the box, because not every device delivers the routing table via SNMP – set e.g. “error below 1” in a copy. For SNMP, “Fetch interfaces from the probe” lists the interfaces to tick, “Explore OIDs” shows a subtree to take over.
- **Device profiles:** bundles of tests for a device type – ping (reachability), SNMP with a measurement profile, API with a measurement profile (address with `{host}`, authentication). Built in: reachability only, SNMP basic, firewall OPNsense, firewall Palo Alto, router/switch Cisco, Linux server, **NAS Synology**, Proxmox host, Docker host (Portainer). Copy to customise; your own belong to a tenant or are global. A device profile is a template: changes affect devices set up later, existing tests stay.
- **Service tests and device tests:** a test without a device is a **service test** (internet, DNS, website …). A test with “**Belongs to device**” is a **device test** – it counts towards the health of that CMDB device. The switch **Services | Devices | All** above the test list separates both; under *Devices* there is one row per device with state and number of tests, expandable. If a test measures an address that belongs to a CMDB device, the test dialog suggests “Link with device” – it is only linked on click. Only devices of the same tenant; you need write access to the test. In the alert list device tests carry the device as a small chip.
- **Time range (DNS and DHCP dashboards, DNS server statistics):** as for probes – ◀/▶ one window back/forward, "the last …", custom duration (90m, 4h, 3d), fixed period (today, yesterday, this/last week), from–to, zoom out, previous period and "Live". Values exist for 8 days. In the DNS dashboard, servers and performance appear immediately; blocked and suspicious clients (from the query log) follow shortly after and are cached for one minute.
- **Menus of DNS, DHCP and Sync** are grouped the same way as for probes (overview, zones or scopes, tools, servers, administration; in Sync, setup with integrations and schedules on top, the differences below).
- **DNS in a tenant:** dashboard, tool, query log, filter, proxy and setup appear when all DNS servers belong to the tenant (server › tenant or assign global entries) – otherwise only with global permissions.
- **Integrations with devices** (UniFi, Proxmox, Home Assistant): device monitoring is switched on right away when created. If it is off for a source, Monitoring › Devices shows a hint with "Switch on".
- **Edit several tests together:** the measurement profile is a choice by name instead of a number.
- **Sidebar:** grouped into Overview (dashboard, alerts), Probes, Measurements (tests, test packages, location groups), Analysis (dashboards, charts), Profiles (device, measurement and threshold profiles) and Administration; counts are right-aligned, including 0.
- **Grouping of tests:** "by layer" (L7 … L3), **"Internet / internal"** or "one list" – for a probe and under Tests. The view is detected from the target: public addresses and names = internet; private addresses, placeholders like {gateway}, names without a dot, internal suffixes (.lan, .local, .home …) and zones of the plan = internal; speed test = internet, SNMP, DHCP and device tests = internal. It can be set explicitly in the test under **View**.
- **Alerts in the status:** "Alert 09:57–09:58 +2" means three not yet acknowledged alerts in the last 24 hours. Hovering opens a list of all of them (level, time, duration, message); clicking an entry shows the history right around that alert. An open alert shows its start, message and who took it over.
- **Global and own profiles:** Device, measurement and threshold profiles are shown in two tables: **Global** (built-in or without tenant – for everyone, unchangeable) and **Own** for the selected tenant (under Global: the profiles of all tenants). Tick global ones and "Copy to …" creates own copies that can be adapted. "In use" counts the tests using the profile (device profiles: the tests created from it). Built-in profiles are deliberately not copied when a tenant is created: they stay current when the Leitstand ships new values; only what you want to adapt gets copied.
- **Column search (the same everywhere, as in IPAM › Addresses):** For the tests of a probe, under Tests, Test packages, Device profiles, Measurement profiles, Threshold profiles, Deployment areas and under Monitoring › Devices there is a field "Search all columns" at the top and a filter field per column below the headers. Rules: text = contains, `=text` exact, `!text` does not contain, `-` empty, `*` not empty, for numbers `>80` or `<10`. Columns with fixed values (state, origin, on/off, deployment area) offer a choice. Esc clears a field, "Reset filter" clears all. For long lists (400 entries or more) the text fields filter only on **Enter** – so typing stays smooth. If a page has several tables (layers, packages, measurement profiles API/SNMP, deployment areas), their columns line up; the filter row then sits in the topmost table or per package.
- **Tests list:** search, filter by kind and state (remembered), sortable columns, origin (template/copy), on/off right in the row, copy icon. Tick two or more tests of the same kind › **Compare …** shows the settings side by side and aligns chosen ones – target, server, user and credentials stay per test.
- **Templates and copies:** “Tests › From template …” (tabs per category, search) offers example tests (ping, DNS with and without cache, filter works, website, speed test, SNMP, Portainer, Proxmox, Home Assistant). “Copy …” in the test dialog clones your own test including its stored credentials.
- **DNS tests:** the probe asks the server itself, without cache and search domain. “Expected answer” is part of the answer or a response code (NXDOMAIN, REFUSED, SERVFAIL, NOERROR). Errors come with a hint what usually causes them; the help in the test dialog lists typical settings.
- **Agent update:** by default the probes fetch a new version themselves (*Setup › Update agents automatically*). A running update shows “Update running …” at the probe and in the sidebar. If a new version does not start, the probe returns to the previous one and reports it.
- **Sidebar:** long site names are shortened with “…” (full name on hover); “Short name” at the top shows only the site code.
- **Threshold profiles:** named sets of warning, error, direction (above/below), loss (ping), alert delay and all-clear delay – selectable in the test; values in the test itself take precedence. Built in: LAN strict, Internet normal, DNS, website, link utilisation, speed test fibre.
- **Alerts:** an alert is only raised when a threshold is violated for the whole *alert delay*, and only ends when everything has been OK for the *all-clear delay* (0 = immediately). Status lights and dashboard show the confirmed level; ongoing violations show “alert after …”. **Alerts** lists active and past alerts with level, start and end (time zone in the column header; tooltip with the probe's local time), duration, peak (for loss alerts the highest loss in %, otherwise the highest measured value – always with unit) and message.
  - **Filter:** search in test, probe and message plus choice of probe, kind and level.
  - **Group related:** alerts starting within 3 minutes form one group with a likely cause (same probe → probe or local network, e.g. DNS; several probes → shared path or target). Click expands the group.
  - **Clicking an alert** opens the test's history around the alert.
  - **Acknowledge** means "seen" and applies to all users – single, per group or "acknowledge all shown", optionally with a note (shown with the alert and in the log). A running alert can be acknowledged as "taken". The number next to "Alerts" counts unacknowledged alerts; "only unacknowledged" filters the list. Clicking "✓ name" undoes the acknowledgement.
  - **Mute:** for a known problem that keeps coming back until it is fixed (e.g. a line replacement in 10 days) or for maintenance. In a test's history "Mute …" or in the acknowledge dialog "Then mute". Choose warnings only or warnings and errors; 1 h to 30 days, until a date or *until OK again* (ends by itself once the test is OK); this probe only or all probes with the test; optional note. Alerts are still recorded (🔕 in the list) but don't count as open, don't show as a hint in the test row and appear dimmed at the bottom of the dashboard; the status light still shows the real state. Active mutes are listed at the top of the alerts page – remove them there or by clicking 🔕 in the test row.
  - **In the history** alerts are shaded (yellow = warning, red = error); the tooltip names period and message. A finished alert stays in the test row as "Alarm 00:34–00:38" until it is acknowledged (at most 7 days) – click shows the period, the tick next to it acknowledges.
- **Forecast:** “Forecast” in the history draws a trend line from the values in the range, extended 30 % into the future with a spread band, and tells when warning or error will probably be reached.
- **KPIs:** per test (or per value for API/SNMP) hourly, daily or weekly values as maximum, average or minimum – with violations per period and a forecast for the next periods. Based on the hourly values (400 days). “Keep hourly values only” in the test saves space: single values only 2 hours.
- **Shared time line:** expand several tests (“Expand all”); the mouse shows the same time in all charts, a click pins the line. The table can be sorted and searched.
- **Charts:** your own charts with several series – also from different probes and devices. Two units get one axis each (e.g. throughput left, ping right). “**Build sum …**” adds up ticked series of the same unit, e.g. the WAN interfaces of two firewalls to “internet total”; “show only the sum” hides the single series.
- **Dashboards:** create once, view for a site, a site group or globally. Tiles: test on all probes in scope (per probe, sum, average), fixed chart, KPI, state of the tests.
- **Smoke ping:** many pings per measurement (default 20 every 5 minutes); the chart shows the spread as “smoke” and the median, coloured by loss.
- **Compare with:** in a test's history show utilisation or **throughput** (in/out, right axis) of an SNMP interface.
- **Site groups:** group sites – view in the dashboard, tests for the whole group.
- **From outside:** only expose `/api/probe-agent/` and `/probe-install/` (e.g. a separate proxy host in Nginx Proxy Manager); everything else stays internal. The guide in the view shows the settings.
- **Permissions:** probes, tests and groups belong to a tenant or are global. Read: whoever sees the tenant; maintain tests: write permission; set up, disable and delete probes and settings: administration (admin) of the tenant or global.

## Monitoring › Devices

**Filters:** at the top the state (all, problems, critical, warning, unknown, OK) and **properties** – each click *any → only → without*: monitored, in the CMDB, muted, rests in between, ignored, no longer reported, update available (e.g. “without muted”). Muted devices do not count in *critical/warning* – they have their own **Muted** box.

**Own thresholds per device:** **Thresholds …** on a device relaxes or tightens the number rules of the Home Assistant mapping for this device only (e.g. weaker Wi-Fi signal in the basement). An empty field switches that level off for the device.

**Names:** if you rename a device in the source (e.g. in UniFi), the linked CMDB device follows – but only if it carried exactly the source's old name; names you set by hand stay.

**Histories:** when you expand a device, the histories of its device tests stay closed until you click one. Live up to 1 hour the chart moves finely with time; on refresh it stays instead of briefly disappearing. Outage areas sit centred on the affected measurements.

**No longer reported:** if you delete a device in the source (e.g. in Home Assistant), monitoring shows it as “no longer reported” – the filter **no longer reported (count)** shows only these. They disappear by themselves after 30 days, **Remove now** (single or for all marked) does it right away. Ignoring is not needed for this.

**Rests in between:** for devices that only report from time to time (smoke detectors, battery sensors): offline is normal up to a chosen time (6 h – 7 days) – the device is OK (“resting”), does not alarm, and only becomes critical without a sign of life beyond that. Battery and other values are still checked. Unlike **Mute** (for maintenance, limited in time) and **Ignore** (permanently not monitored at all).

**Multiple selection:** marked devices can be added to the CMDB, muted, marked as “rests in between”, ignored or monitored again, and – if no longer reported – removed together.

**Device actions** (also explained on hover): **Add to CMDB** creates a new CMDB entry from the source data and links it. **Link with CMDB** attaches the device to an existing entry (no new one). **Mute** for a while: alarms are recorded but do not count as open. **Ignore** permanently: greyed out, no alarms, no link – “Monitor again” lifts it.

The **one list for the health** of all devices. It shows every **infrastructure device in the CMDB** – also without a source (then “not monitored” with **Set up monitoring …**) – and everything the sources report, even if it is not (yet) in the CMDB (“not in the CMDB”).

**Where the data comes from** – never from the Leitstand server itself, but from where the device is reachable:

- **Sources (central):** the integrations **UniFi Network** (switches, access points, gateways with ports, PoE, LLDP), **Proxmox VE** (hosts with storage, ZFS, disks and backups; VMs, LXC) and **Home Assistant** (e.g. Shellys, robot vacuum – anything HA knows). Leitstand only queries the controller, cluster or HA, not every device.
- **Device tests (at the location):** tests of the **probes** that belong to a CMDB device – ping, SNMP (CPU, RAM, interfaces, routing table), API. This brings firewalls, servers, NAS and everything without a controller into monitoring, also at other locations that are only reachable from there.

**Health model.** A device's state is made up of **dimensions**; each has a state and a reason:

| Dimension | From | Example |
|---|---|---|
| **Reachability** | source (online/offline), ping, no answer via SNMP/API | “offline (UniFi)”, “Ping: loss 100 %” |
| **Resources** | source (CPU, RAM, temperature, storage), SNMP/API values | “CPU 97 %” |
| **Interfaces** | documented ports without link (rack docs), SNMP interfaces | “Port 3 without link (documented)” |
| **Function** | API values, services, number of routes | “Routes 0” |
| **Maintenance** | firmware update available | a note only, never critical |

States: **OK**, **Warning**, **Critical**, **Unknown** (data stale, probe offline, no result yet), **not monitored** (no source, no test), **Maintenance/stock** (stock or retired – no alerts). The **overall state** is the worst of the dimensions, with that dimension's reason. Per dimension a real statement (OK/warning/critical) beats “unknown” – if the probe is offline but UniFi reports the device online, reachability stays OK. Source limits: CPU 80/95 %, RAM 85/95 %, temperature 75/85 °C, storage 85/95 %; for device tests the thresholds of the test or measurement profile.

**Proxmox hosts** additionally deliver: usage per storage (warning from 85 %, critical from 95 %), **ZFS pools** (DEGRADED = warning, FAULTED/UNAVAIL = critical), **disks** (SMART failed = critical, SSD with 10 % life or less = warning) and the **last backup** (failed = warning under *function*). The details show storage, pools and disks side by side. The role PVEAuditor is enough for all of this; **available package updates** require more rights in Proxmox – without them the note is simply missing, without an error.

**Home Assistant as a source.** HA knows many devices, including services, weather or the sun. Only HA devices that match a **mapping per device type** are monitored (*Sources …* › Home Assistant › Mappings per device type):

- A mapping has a **pattern** on manufacturer, model, integration, name or area (regular expression) and **rules**: which entities (domain, device class, pattern on the entity ID, unit) count towards which dimension – as a number with limits, as a state (e.g. warning on `on`) or as an update entity.
- **Built in:** *Shelly* (manufacturer `^shelly`: device temperature from 75/90 °C, Wi-Fi signal from −78/−88 dBm, fault sensors such as overheating, firmware update), *Dreame robot vacuum* (manufacturer `dreame`: error, state “error”, battery down to 15/5 %, wear parts such as brushes, filter, mop below 10 % as a maintenance note, firmware) and *General* (fault sensors, battery, update – off without a pattern until you set one). Shelly and Dreame are switched on. Built-in mappings can be switched on and off, their pattern adjusted and **copied**; your own mappings take precedence.
- **Reachability** always comes from HA: if all entities of a device are “unavailable”, it is offline (critical). If HA itself fails, its devices are “unknown”.
- **Combine with ping:** an additional probe ping test (device profile “Reachability only”) measures the device independently of HA. If HA fails, reachability then stays OK; if HA reports the device unavailable although it answers ping, the problem lies with HA, not the network.
- **Access:** a dedicated HA user (without administrator rights) with a long-lived access token under *Sync › Integrations*. Only devices, entities and states are read via the WebSocket API – Leitstand switches nothing. The IP comes from the device's configuration URL in HA (present for Shellys), the MAC from its connections; this is how the device finds its CMDB entry. Location rules can also use the **area (HA)**.

**Dependencies:** if the uplink (switch or Proxmox host) is offline, a device behind it counts as **unknown**, not critical – there is only the uplink's alert. If the measuring **probe** is offline or deleted, the state is “Unknown – no measuring point”.

**Timestamps and freshness:**

- **Last poll** (column and details): when the source was last polled successfully.
- **Last seen by controller** (UniFi): when the device last checked in with the controller.
- **Last in poll**: when the device last appeared in a response of the source.
- If the data is older than three times the poll interval (at least 10 minutes), the state is “**Unknown – data stale**” instead of the old value.

**Setup**

1. **Source (for devices with a controller)** – create UniFi or Proxmox under *Sync › Integrations* (address, account or API token **read-only**, space; the credentials are stored encrypted there and never leave the server). Then switch it on here under **Sources …**: interval (1–60 minutes), **default location**, location rules and which alerts are raised. “Poll now” fetches immediately.
2. **Device tests (for devices without a controller)** – create the device in the CMDB (with location and address) and choose **Set up monitoring …** (in the CMDB on the device, or here in the row of a device that is not monitored): pick a **device profile** (e.g. firewall OPNsense), check the address, the measuring point – default is the **probes at the device's location** – and the credentials (SNMP community or v3, API key). The credentials are stored encrypted and only go to the probe, never back to the browser. Tests of the same kind that already exist are not created twice. Existing tests (e.g. an existing SNMP test of the firewall) need not be recreated: **Link existing test …** or “Belongs to device” in the test. **Many devices at once** (e.g. all Shellys with ping): tick the devices here in the list (or in the CMDB) and choose **Set up monitoring …** in the bar. Devices not yet adopted are first added to the CMDB (name, MAC, vendor, model, location from the location rules). The dialog shows the **address for the tests** per device – prefilled from the CMDB, otherwise from an IPAM address whose host name matches the device name (e.g. NAS920 ↔ nas920.home.lan), otherwise from the IP the source reports (for Shellys from Home Assistant). Next to each field it says where the address comes from; you can change it or enter a missing one. The same applies in the single dialog. The device profile is suggested by name, vendor and model (e.g. Synology → NAS Synology). **Assign the address to the device in the CMDB** (option in the dialog, on): the measured IP is attached to the device so the CMDB and monitoring show IP and MAC; if it is missing in IPAM, it is created in the smallest matching network. As a safeguard, an address that has a different name or a foreign MAC in IPAM (e.g. a phone whose IP was entered by mistake) is left alone – you can confirm it explicitly in the device's *Monitoring* section with **Assign IP to the device**. As long as a device has no address, monitoring shows the IP from the device tests with the suffix “(test)”. The probe comes from the device's location (or a chosen one); devices without an address or without a probe are skipped and listed, existing tests count as skipped. All of it is one undo step. **Add to the CMDB (n)** in the same bar only adopts, without tests.
3. **Link with the CMDB** – reported devices look for their CMDB device themselves: fixed link → MAC → IP → name, always in the integration's space. If it is missing, **Add to the CMDB …** creates it (name, MAC, vendor, model, serial number, location). **Link with CMDB …** fixes it, **Ignore …** hides it (no alerts). Monitoring also works without a link; the link adds rack port status, location from the rack, port alerts and VM alerts.
4. **Put it in the rack** – choose the device in the rack item. From then on the rack shows the real link per port, and the item is outlined yellow on warning, red on critical and dashed on unknown (OK stays without an outline).

**Rules: what happens when …**

| Event | Result |
|---|---|
| Device deleted | The device tests keep running as **service tests** (without a device). The delete dialog shows the number; undo restores the link. |
| Device to stock / retired | Tests keep measuring, but **without alerts**; state “Maintenance/stock”. When retiring: keep, pause or delete the tests. |
| Link removed | The test keeps running as a service test. |
| Test deleted | The device stays; without a test and without a source it is “not monitored”. |
| Probe offline or deleted | “Unknown – no measuring point”. |
| Device is now at another location | Note “The device is at a different location than the measuring probe – move the measurement?”. Nothing moves automatically. |
| Device moved to a space of another tenant | The link is removed, the test keeps running, an entry goes to the log. |

**The list** is grouped by **location** (can be switched off; the location filter also offers **without location** – devices that get no location from the CMDB, rack, rule or source) – the basis for later location views; each location header counts the devices per state. A coloured stripe on the left shows each row's state. For devices without a source, CPU, RAM, temperature and firmware are filled from the SNMP/API values of the device tests (e.g. Synology); “last poll” is then the latest measurement. Per device: name with type and model, state with reason and notes (“Probe” = there are device tests, port, muted), IP, firmware (arrow = update available), uptime, CPU and RAM as bars (yellow from warning, red from error), temperature, ports as a small strip (each square one port, bright = connected) with PoE, or clients for access points, CMDB entry (“+ CMDB” adopts it) and last poll. Clicking a column header sorts (again = reverse, remembered). On narrower screens the table hides firmware and location, then IP, uptime and temperature, so nothing scrolls. At the top the tiles devices, **critical**, **warning**, **unknown**, **not monitored**, updates and not in the CMDB – a click filters. A click on a row expands the details: the **tiles per dimension**, source, timestamps, vendor/model, serial number, MAC, “connected to” (uplink or Proxmox host), location with origin, rack, the **device tests** as a table like under *Probes › Tests* (state, type, target, value, probe, last result) – clicking a test expands **the same view as under Probes**: history or key figures with time range, baseline, comparison and mute, for SNMP the value and interface tables with throughput chart; if several probes measure, the view is shown per probe one below the other. In the CMDB dialog the tests appear compactly with their **latest measurements** (per probe: ping with response time, loss, jitter, min/max and packets; SNMP/API with system name and all values of the measurement profile – yellow or red from the warning or error limit, limits and dimension in the tooltip; for SNMP the expandable **interfaces** with link, speed, throughput, utilization and errors) and the **port table** – link, speed, PoE, errors, what the rack docs say is connected and the LLDP neighbour. Marked red: documented but no link; “not documented”: link, but empty in the rack docs.

**Location of a device:** set in the CMDB → location of the rack it is mounted in → **location rules** of the source → **device pattern at the location** → default of the source. The details show where it comes from.

- **Location rules** (*Sources …* › Location rules): field (name, model, IP, tags from Proxmox, type), pattern (regular expression) and target. **Code from match** takes the first group or the whole match and looks for the location with that code or name – e.g. name `GAS-SW-01` with `^([A-Z]+)-` → code `GAS`. **Fixed location** assigns everything that matches to one location (e.g. `^AP` → Bad Hofgastein). The first matching rule wins; below each rule you see which reported devices it matches.
- **Device pattern at the location** (*Locations* › Edit): a regular expression on the device name directly at the location – handy when the names already contain the place (e.g. `(hofgastein|ATGASHO)`).
- Only locations of the matching tenant are offered and accepted (own and global ones, for autonomous tenants only their own).

**Alerts** – they appear in the **shared alert list** under *Probes › Alerts*, with acknowledging, grouping and filters as for the probes:

- From the **sources** (can be switched off per source): **device offline** or VM/LXC **stopped** (VMs and LXC only when they are in the CMDB or switched on in the source); **port without link** – only for ports marked as used or labelled in the rack docs; **source unreachable** – after three failed attempts in a row, meanwhile the last state stays, without offline alerts.
- From the **device tests**: like any probe test (thresholds, alert and clear duration); in the list with the device as a chip. If the device is in stock or retired, they are recorded silently.
- **Mute** per device (hours, days or until lifted, with a note): alerts are recorded but do not count as open.

**What belongs where:** sources, assignments, adopted devices, device profiles, test links and mutes are configuration – undo, time machine and log apply. State, measurements and alerts are written continuously by the system itself. Rights: sources can be seen by whoever may read the integration's space and changed by whoever may write there. Linking device tests requires the right to maintain the test; test and device must belong to the same tenant.

## Diagrams

Network diagrams are built from **building blocks** and can be **edited** freely. The building block provides a ready, standard-compliant layout; names and addresses are **placeholders** filled by the network plan or by you. What you move or add is kept when you switch variants.

- **Draw from the devices:** when creating, choose "From the devices (OPNsense, UniFi)". Leitstand reads the firewall (name, version, own MACs), gateways/WAN, interface networks and from UniFi all devices with their uplink (which device and port, speed, wireless) through the integrations under sync and draws the plan following the blueprint: internet and providers at the top (responsibility provider), the firewall in the middle, below it the tree of switches down to the access points (responsibility site), the network overview on the right. **Update from devices** re-reads: names, models, addresses and new devices are added, missing ones are marked "no longer found" – your layout and texts changed by hand stay. **Rebuild from the devices …** redraws both views from scratch and discards your own elements and moves (after confirmation, undo with Ctrl+Z).
- **Two views:** **Devices (L1/L2)** shows the cabling (firewall, switches, access points with ports). **Logical (L3)** shows what the firewall routes: every network as a segment with VLAN, address range and gateway, coloured by type (DMZ, IoT/OT, guests, VPN …), plus routers inside your own networks (e.g. a Docker host acting as gateway) below their segment. Each view has its own elements; what you add in one view belongs to that view.
- **Detecting providers:** only a gateway that is not inside one of your own internal networks counts as a provider. Gateways in the LAN are drawn as routers in the network; the WAN network appears as transit at the provider, not in the network overview. VLAN IDs come from the OPNsense VLAN list, otherwise from UniFi or the interface name (e.g. “lan_vlan5_dmz”).
- **Sheet:** A4, A3, A2 or free, orientation automatic, landscape or portrait. The drawing area takes the aspect ratio of the sheet and prints exactly onto it. Below you see how large the smallest text will be on A4, A3 and A2 – below 6 pt choose a larger sheet.
- **Background video:** **Video** at the top right turns the background video off (then fully black, the video pauses). When on, opacity, dimming and blur from the settings apply.
- **Zoom:** the mouse wheel zooms at the pointer, Shift+wheel scrolls, middle mouse button or space + drag pans, keys + and − zoom, 0 fits, 1 shows 100 %. Also for racks.
- **Right-click:** on an element: edit, connect, copy, duplicate, align, delete. On an empty spot (also inside frames): insert a device, text or info box right there, paste from the clipboard.
- **Multiple links:** several cables between the same devices run in parallel within the symbol width, with staggered bends and labels stacked below each other (e.g. “LAG 1”, “LAG 2”).
- **Live:** shows a dot at each device with the status of the probe tests targeting its IP or hostname (green, yellow, red; the tooltip names the tests). Refreshes every minute; muted alerts don't count.
- **Create:** Diagrams → "+" → name and location. The first building block is the **site core** with the variants provider *one/two*, firewall *single/HA pair*, core *single/stack*, out-of-band *on/off*; view *logical (L3)* or *devices (L1/L2)*.
- **Edit:** click an element (Shift+click for several, Ctrl+A all) and drag – everything snaps to the grid. Arrow keys move (Shift = 5 units, Alt = half), Del deletes (building-block elements are hidden and can be shown again at the top), Ctrl+D duplicates, Ctrl+Z/Ctrl+Y undo/redo, Ctrl+mouse wheel zooms.
- **Smart moving:** the mirrored counterpart (e.g. firewall 2 to firewall 1) moves symmetrically – with Alt only the one device. Frames and areas grow when a device inside goes beyond the edge; a moved frame takes its content along. Connections follow, the internet field spans the providers.
- **Add:** *device* (20+ symbols: network, servers, end devices, provider), *text*, *frame* (area or coloured zone) and *info box* (title and lines, e.g. DHCP details). *Connect*: click the first, then the second device; line type (primary, backup, planned, HA, stack, management, internet) and label on the right.
- **Box selection:** drag an area on empty space (Shift adds). **Guides:** while dragging, a device snaps to the centre or height of other devices and to the centre axis, and the line is shown (Alt turns this off). **Copy/cut/paste** with Ctrl+C/X/V, also into another diagram. **Move a bend:** drag the round handle of a selected connection with a bend.
- **Several selected:** centre, same height, distribute horizontally/vertically, mirror on the centre axis.
- **Values:** *by hand* beats *from the network plan* beats *from the naming pattern*. Location name and code from the location, hostnames from the naming pattern (`{code}`, `{role}` FW/CS/OOB, `{nr}`), management IPs from the address with that hostname. Own texts may use placeholders like `{site.code}` – unknown ones appear on the right under "own placeholders". Empty required placeholders show as ‹name› in amber in the plan and in the list on the right.
- **Colours and output:** *dark* or *light*; SVG and PNG (four-fold resolution) follow the choice, **print** is always light (A4 landscape). Grid and selection do not appear in the output.
- Changes are saved automatically. Deleting a diagram asks first and cannot be undone.

## Racks

- **View:** name and details of the rack are in the panel on the right – above the rack only a small *front/rear*. “Fit whole sheet” shows the rack as large as possible (print and export keep the title).
- **Ports:** **blue** = in use but without a connector (no cable to a peer in the rack), **green** = connected; active links flicker like a switch's activity LED. Red = documented but no link; ochre = link but not documented.
- **Port assignment:** clicking a patch panel or switch (not a port) opens a card with all ports – state, target, speed and PoE; clicking a port opens it for editing.
- **Monitored devices** show a power LED: breathing green, ochre on warning, red and faster on error.

Under **Racks** you document cabinets and what is inside them – to scale, front and rear.

- **Create a rack:** name, location, room, position in the row, height in U, numbering (U 1 at the bottom or top), width and depth, mounting (**floor rack** or **wall rack** with the height of its bottom edge above the floor), load limit and power budget.
- **Equipment:** click a free U to mount there. Kind (server, switch, firewall, patch panel, storage, UPS, PDU, shelf, blank …), side, depth, height in U and details such as vendor, serial, IP or power. Equipment can be linked to a device in the Network plan.
- **Depth:** full depth occupies front and rear; on the other side you see the device rear (power supplies, fans, ports) with a label. Patch panels, blanks, cable managers, shelves and PDUs are created with half depth by default. Half depth only occupies its own side, leaving room behind.
- **Partial width and shelves:** with **Width** and **Offset left** (or the quick pick half, third, quarter) devices sit side by side. A **shelf** may be **0U** high: it is then just a tray at the bottom edge of the U and takes no space; the devices on it get their own height and position.
- **0U on the side:** vertical PDUs and cable managers sit in the left or right side channel.
- **Moving:** drag devices along the U scale; partial-width devices also horizontally. Occupied places are refused in red.
- **Free-standing and stacked:** enter devices standing on a shelf (NAS, mini PC, desktop switch) as “Free-standing” with their real height (mm). “Stands on” picks a device below – e.g. stack an NVR and a modem on the switch. Catalogue devices meant for standing bring height and width along.
- **Any height:** free-standing devices need not sit on a U edge. In the dialog enter the **bottom edge above the rack floor in mm**; dragging moves them millimetre by millimetre and snaps to shelves, devices and U edges (hold Alt for no snapping).
- **Several devices together:** Ctrl/⌘ or Shift + click selects several items; right-click “Select everything from here up/down” takes the whole rest. Drag the selection together, or use arrow ↑/↓ or “Move by …”. Ctrl/⌘ + A selects all, Esc clears the selection. **Del** removes the selected device or selection – always with confirmation. It only moves if everything fits; otherwise nothing changes.
- **Changing the rack height:** change the height in the rack dialog and choose whether U are added or removed at the **top or bottom**. Devices stay physically where they are; if the edge is on the U 1 side, only their numbers shift. Removing only works if nothing is installed there.
- **Shelf with brackets pointing up:** right-click the shelf → “Brackets pointing up” (or in the dialog). The plate then sits at the bottom of its U and devices stand on it in the same U – saving one U. Devices already standing on the shelf move along to the new height.
- **Optional rack mount:** devices like the Pro Max 16 PoE come from the catalogue free-standing at their real size. “Installed with rack-mount kit” in the dialog or right-click → “Fit rack-mount kit” puts them on the rails with brackets, occupying the whole U. Anything stacked on top moves along.
- **Rear side:** “Front + rear” or “Front only” in the toolbar (applies to all racks and is remembered). The rear view also shows half-depth devices mounted at the front – from behind, slightly dimmed because they are further away.
- **Colours:** patch panel, cable manager, blank and shelf have their own colour in the dialog (light grey, grey, anthracite, black). The cabinet comes in black, anthracite, grey, light grey and light grey with a dark interior.
- **Roof and floor:** in the rack dialog choose perforated sheet, vent slots, closed, fans or brush strip for each.
- **Connecting ports:** clicking a port (patch panel, switch, router, rear side e.g. NAS LAN) opens it: target, in use, note (a port with a target or label always counts as plugged in). Plug colors: **blue** = only marked as in use, **green** = in use with target/label or connected, **green and gently blinking** = link up or the far end is reachable, **reddish** = documented, but no link according to monitoring, **amber blinking** = link according to monitoring, but not documented. Where “link” comes from: if the item is linked to a device known to **device monitoring** (e.g. a UniFi switch), the real port state applies – also for the patch panel end whose far side is that switch port. Otherwise, as an approximation, the device at the other end must be reachable by the IPAM ping (via the device or IP of the item, not older than 24 hours). The tooltip and the port dialog show speed and PoE power – and “Connect to another port …”: then click the other port. The connection is stored on both ends; “Disconnect” removes it. Hovering over a connected port highlights it and the other end, joined by a line.
- **Assigning power:** click an outlet of the power strip → choose the connected device or “Click device in the rack …”. Used outlets show a plug; hovering an outlet or a device shows the counterpart, and the device's side panel names the strip and outlet.
- **View:** “Front + rear”, “Front only” or “Side”. In the side view the rails can be dragged (5 mm steps, Alt: 1 mm); the distances front → rail, rail → rail and rail → rear are shown in mm below. The slider icon toggles dimmed rear devices and shadows in the rack.
- **Cabinet:** dark interior as its own option (it is drawn darker than the cabinet anyway), back wall plain, perforated, slotted or honeycomb, rails metallic, grey, anthracite or black, rear rails present or not. The rack dialog shows a live preview (front and side).
- **Patch panels:** in the item dialog under “Patch panel” choose the medium (copper or fibre), connector (RJ45, keystone, LC duplex, SC, MPO/MTP), fibre type (single-mode UPC/APC, multimode OM1–OM5 – adapters get the standard colour), rows, groups and numbering (by row or column); the count comes from “Ports”.
- **Fractional heights:** for free-standing devices enter the height in mm or in U (e.g. 1.3 U) – the fields convert. A shelf only occupies its plate: with brackets pointing down it sits at the top of the U, and a device below may reach right up to the plate.
- **Spare space and cable entry:** many cabinets have room below or above the rails, e.g. for cables. Enter it in mm in the rack dialog and pick the entry (brush strip or open cut-out) – it is drawn in the rack.
- **Rack catalogue:** “Cabinet model” in the rack dialog opens vendor racks (e.g. DIGITUS, Rittal) with filters by vendor and floor/wall rack. The choice fills in height, dimensions, mounting, colour and vendor; everything stays editable.
- **Cabinet colour:** black (RAL 9005) or light grey (RAL 7035) in the rack dialog.
- **Port assignment (patch panel):** clicking a port opens target (room, outlet, device), “in use” and note. Ports in use show a plugged connector, ports with a target a dot; the list is shown with the device on the right. The equipment dialog edits the whole assignment at once.
- **Clone and move:** “Clone rack …” (sidebar, right-click) creates a copy – empty, with all or with selected equipment; serial numbers, asset tags and network plan links are not copied. “Move to another rack …” puts equipment into another rack (first free position or chosen U).
- **Catalogue browser:** “From catalogue …” (sidebar), right-click a free U → “Mount from catalogue …” or “Choose …” in the equipment dialog. Filter by vendor (all, per vendor, generic) and kind, search model, part number and features; every card shows the front, dimensions, weight and power. The filter is remembered.
- **Vendor catalogue:** in the equipment dialog choose “Device from the vendor catalogue” at the top (e.g. Ubiquiti › Pro Max 16 PoE). Height, depth, ports, power and weight come from the datasheet; the front shows the original port layout. Narrower devices sit centred with extended mounting brackets. Right-click a free U to mount a catalogue device directly.
- **Right-click:** on a device: edit, duplicate, show or hide the name, switch side, toggle depth, one U up or down, set status, remove. On a free U: mount here, insert a blank panel, cable manager or shelf directly. On a rack in the room view: open, edit, delete.
- **Room view:** a click on the room (in the list or in the path bar) shows all racks of the room side by side in front view, to scale with floor and height scale. Wall racks hang at their mounting height. Click a rack to zoom in, the arrows next to its name go to the neighbouring rack, dragging changes the order.
- **Figures:** on the right you see used U front and rear, power against the budget and weight against the load limit.
- **Output:** dark or light, print (always light, A4), SVG and PNG – for one rack or the whole room.

## Users and rights (IAM)

Under **Administration › IAM**: at the top the **tenants**, below **Rights**, **Users** and **Groups**. Applies to Leitstand and the network plan together.

**Principle – kept simple:**

- Rights are given to **users** or **groups**. Simplest: rights to the group, users into the group.
- Rights hang on a **tree**: *Network plan global* (with the global spaces) · *Tenant* (with its spaces). Rights for the Leitstand (start page) are granted in the Leitstand itself via the **account menu › Users & rights**.
- **Inheritance:** a space inherits from its tenant, global spaces from “network plan global”.
- **Override:** an entry directly on the space applies instead of the inherited one – more rights (e.g. tenant read only, but space “Home” read + write) or fewer, down to **no access** (the space is then invisible).
- **Precedence:** a user’s direct rights take precedence over their groups; with several groups the highest role applies.
- **Superusers** may do everything. The built-in `admin` is always a superuser (emergency access via `ADMIN_PASSWORD`).

**Roles**

| Where | Roles |
| --- | --- |
| Leitstand (start page, granted in the Leitstand) | Viewer · Editor (tiles, design) · Admin (integrations, settings, users). Whoever has a right in the network plan automatically sees the start page as viewer. |
| Network plan global | All network plan users may read · **Read + write** for global entries and global spaces |
| Tenant | Read · Read + write · Admin (additionally integrations with credentials and granting rights in the tenant) |
| Space | No access · Read · Read + write · Admin – overrides what is inherited |

**Rights tree:** each row shows its entries as chips (user/group and role); dashed chips are **inherited** and are changed at the parent entry. “+ Right” grants a right, clicking a chip changes or removes it. **Effective rights for …** picks a user or group – each row then shows what finally applies there and why (direct, via group X, inherited from …, overrides, superuser).

**Users:** “Create local user …” with user name, display name, email, password (at least 10 characters – please use your own and do not write it down anywhere) and groups. Edit: display name, email, new password, groups, lock, superuser (superusers only). Users from Microsoft Entra ID sign in via Microsoft.

**Groups:** name, description, local members and optionally a linked **Entra group** (its members join automatically at sign-in).

**Advanced …** opens the Leitstand administration for Microsoft Entra ID, signed-in devices (sessions), API keys, the audit log and the accounting log.

**View as (for testing):** superusers can view the network plan and Leitstand with the rights of a **user** (Users › “View as”) or a freely composed **role** (“Test a role …”: Leitstand role, network plan global, role per tenant) – without creating a test user. It applies only to your own session; a notice with **End view** is shown at the top and the user button is marked. Changes in the view run with exactly these rights and appear in the log as “admin (als …)”; start and end are in the audit log.

**What you see without rights:** without write permission “read only” appears next to the tenant at the top and the buttons for changes are greyed out. Spaces with “no access” appear nowhere – neither in the tree nor in devices, monitoring or Sync. Undo and redo apply to your own areas; if someone else changed the same entries afterwards, undo is refused. **My rights …** in the user menu shows what you may do where.

## Administration › Data: import, export, log

Everything that used to be in the “Data” menu is now a page of its own under **Administration › Data**: import, export, data maintenance (attributes, addresses without network, assign global entries), backup and history (time machine, log) and settings and integrations.


- **Import (CSV/Excel/XML)** – the target is the selected space (tenant / space). Choose a file or paste a table. Columns are detected **by name and by content** (CIDR, masks 255.255.255.0 or 24, an IP on a network boundary with a mask next to it, MAC, hostnames, an IP column in network lists as gateway – even without a header row). In the preview you decide per column **what it becomes**: a network plan field, security zone or VRF (by name; missing ones can be created), an existing custom field or **a new custom field from the column**; name and description may come from several columns. With **Values** you decide per occurring value: for status the mapping (e.g. Assigned → assigned) or “skip row”, otherwise keep, **replace with …**, leave empty or skip the row. Invalid VLAN IDs are flagged (“only conspicuous”) – replace them or import without VLAN. Empty columns are hidden. For **XML** (e.g. from EasyIP) the repeating entries become tables; **All** imports networks and addresses in one action. Existing networks and addresses are updated; the import can be undone. **Excel (.xlsx)** is read directly (all sheets in one action or one at a time; please save old .xls as .xlsx/CSV). **Micetro** exports are understood: “Range” or “Name” with CIDR or from–to (from–to only if it is exactly one CIDR network – otherwise a note), “Network_address”/“Network_mask”, “Title”, “IP Address”, “State” (Assigned → used, Claimed → reserved, Free → free), “DNS names” (the first name becomes the hostname, further names go into the description), “Last Known MAC Address”. Admin columns such as Utilization, Locked, PTR Status or Last Seen are not mapped automatically – assign them to a custom field if needed. Free addresses without hostname, MAC or description are not created. In the network list Micetro exports at most 500 rows at a time – export larger sets via **Reports** (“Run once”, CSV or XML); both report formats are read directly (CSV with multi-line values, XML with `fieldDefinition`/`row`/`col`). In the report: `name` (CIDR) becomes the network, `Title` the name, `IPAM Status` the status (Not Assigned → free), `VLAN Name or Purpose` the VLAN name, `Security Zone` the zone; `None`, `-` and `undefined` count as empty; the root containers `0.0.0.0/0` and `::/0` are skipped. For hosts, `dnsHostName` becomes the host name (trailing dot removed), the custom field `Hostname` and `Description` go into the description; several rows of the same IP (one per A record) are merged; without `IPAM Status`, `claimed` = reserved and `dynamic`/`hasLease` = DHCP. Take over owner, planner and site-code columns as a **new custom field** if needed. Import networks first, then hosts.

  **Locations:** `Location` and `Location Shortname` become **location objects** (name + code) – looked up by code, otherwise by name; missing ones are created with “Create missing”. If the parent network has the same location, the subnet only inherits it (a later change then applies to all). A different name for the same code gives a note. The text field **Interface** (formerly “Interface/place”) is only meant for interfaces now (e.g. EasyIP `INTERFACE`).

  **New fields while importing:** “+ new custom field from this column …” opens a dialog – name from the column header, type guessed from the values (date + time, number, choice with suggested values), inheritable, visible or on demand. The field is created immediately.

  **Overview:** The “becomes” selection is grouped into **Built-in fields**, **Custom fields (attributes)** and **Create new**. Above the table you see how many columns are imported (built-in / custom fields) and how many are ignored; clicking filters the table, e.g. to go through all ignored columns. Imported rows have a coloured marker on the left, ignored ones are greyed out. “Create missing” shows the number of missing zones/VRFs/locations; “Show list” expands the names.

  **Import profiles:** “Save as profile …” stores the mapping **per column name** (not position), the value decisions (e.g. fixing spellings of names) and “Create missing”. At the next import with similar columns the matching profile is applied automatically (“from profile”); new columns are marked **new**, profile columns missing from the file are reported at the top. After mapping, “Update profile …”. Switch or turn off the profile with the selection in the header.
- **Export** – networks or addresses as CSV, for one space or everything.
- **Log** – what was changed when.

## Customising the view

- **Settings** (Data → Settings): **colour theme** (Leitstand, Graphite, Midnight, Forest, Sand, Plum, High contrast – all muted, instant preview), **compact layout**, **thin separator lines** between columns (column headers and data rows can be switched on/off separately) and from how many entries tables are split into **pages**.
- **Columns:** icon on the right above the table → show/hide columns and sort them by dragging. Column headers can also be moved directly in the table.
- **Info fields:** gear in the info box, or move the fields directly.
- The settings are per browser.

### Transparency

Under **Data → Settings → Transparency** (per browser): **hide the start page** while the network plan is open – then only the background video shows through, not tiles and search (default: on). Plus **opacity** and **glass blur** of the network plan and **dimming** and **blur** of the background – with live preview, Cancel restores the previous state. Independent of the settings of the rest of Leitstand.

## Keyboard shortcuts

| Key | Effect |
| --- | --- |
| F1 | this help |
| Ctrl+F | search |
| Ctrl+K | Quick jump to network, device, location, VLAN, rack or view |
| Alt+1 … Alt+6 / Alt+7 / Alt+8 | Areas / Sync / Administration |
| Ctrl+Z / Ctrl+Y | undo / redo |
| Ctrl+C / Ctrl+V | copy/paste attributes (table) or structure (tree) |
| Enter / Tab / Esc | while editing: save + next / next field / discard |
| ↑ ↓ ← → | while editing: row above/below, previous/next field (← → at the start/end of the text) |
| Ins / F2 / Del | in the tree: create / edit / delete |
| Esc | Close dialog, menu or selection list (the network plan itself only closes via the X) |

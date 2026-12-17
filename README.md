# Map Harness

English | [中文](README.zh.md)

Map Harness is a self-hosted map agent. Describe a task in the chat on the left. The agent chooses tools to move the view, draw features and adjust layers on the map on the right.

> I leave Shenzhen Science Park at 7 pm. She finishes work at Coast City at 9. We have ¥5 million for our first home and want to eat dinner together more often.

![Seven views of a Shenzhen home search showing workplaces, driving and walking routes, shops and parks, a restaurant heatmap, grocery detours and the route to the first viewing](docs/assets/demos/shenzhen-home.gif)

**Visit Zhaodong first on Saturday.** The walk from Dongjiaotou Station is about 48 metres shorter to Zhaodong than to Haiwan. Stop at Wanxia Jiarun supermarket and Haiwan is about 34 metres closer. She walks home every day, while he only buys groceries occasionally. The couple’s first test is her commute. Can she leave the shop at 9 pm, take the metro and walk through the front door by 9:30?

*Seven result screens from one DeepSeek V4.1 Flash session via Magpie, edited by topic. The two developments were shortlisted in advance. Driving routes came from Tianditu and walking routes from [OSRM](https://routing.openstreetmap.de/) ([© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)), both calculated before the comparison. The agent searched Tianditu for nearby places, overlaid routes on the AMap basemap (© AMap), mapped restaurant density and compared distances. The couple and budget are fictional. Prices, availability, opening hours and the full evening commute remain unverified.*

[Build from source](#run) · [Download a release](https://github.com/MicTx/map-harness/releases) · [Try a calculation without a model key](map/docs/first-analysis/README.md#verify)

<a id="dual-system-capability-matrix"></a>

<a id="end-to-end-demonstrations"></a>

<a id="map-harness-capability-catalog"></a>

## Field inspections and site comparisons

**Land surveys · Are the factory buildings on the east side of the parcel new?**

Ask a model with image input to compare two images from the same viewpoint and mark roofs that appear new. Flag areas hidden by trees in the earlier image for a site visit. If capture dates are unknown, publication dates alone cannot establish when construction took place.

**Housing maintenance · Where do residents still report flooding after drainage work?**

Overlay reports from several storms with the areas where crews completed drainage work. Look for recurring reports. Mark the storm drain and garage ramp as separate inspection points and check the drainage plans on site. Remove names, phone numbers and unit numbers before sharing.

**Community planning · Which site puts more residents within a ten-minute walk of a new service center?**

In the [site selection exercise](map/docs/first-analysis/README.md), the western site serves two residential clusters with 150 people in total. The eastern site serves just one cluster with 200 people. Would the eastern site still qualify under a tighter budget? The exercise uses a simulated network. Check entrances and detours for a real project.

**Retail expansion · Which of two sites fills a gap in the existing store network?**

Site A has more residents nearby, but how many can already walk to a store in ten minutes? Use the same population data and walking network to calculate ten-minute coverage for existing stores, then add A and B in separate runs. Count each resident once per scenario. Use the gain in coverage to prioritize visits and measure foot traffic on site.

<a id="run"></a>

<a id="run-from-source"></a>

## Quick start from source

> [!WARNING]
>
> This is a developer preview. The assistant can run commands, read and write files, and access the network. Even when you host it yourself, model and map providers may receive request data. Read the [safety guide](SAFETY.md) and start with synthetic data.

Install Git, Node.js `^24.22.3 || >=26.13.1` and pnpm `11.28.5`. Linux and macOS also require a C compiler. See [development prerequisites](docs/development.md).

```sh
git clone https://github.com/MicTx/map-harness.git
cd map-harness
pnpm install
node map/bin/build-web.mjs
node map/bin/map-harness.mjs web
```

1. Open the URL printed in the terminal, usually `http://127.0.0.1:6425`.
2. Add an empty folder as a workspace and configure a [provider](docs/user/guide/providers.md) under **Settings → Models**. For DeepSeek, you can also set `DEEPSEEK_API_KEY` before launch.
3. Copy the [three sample GeoJSON files](map/tools/tests/fixtures/facility-decision) into that folder. Open a map session and ask “Map the two candidate sites and the residential clusters. Color the clusters by population. List the population of each cluster and the total.”

Open the population layer’s attribute table. The three records should total 350 residents. If a site hides a residential cluster, ask the assistant to hide the site layer temporarily.

Source builds store data in `~/.map-harness-dev/<checkout-key>` by default. Stable service packages use `~/.map-harness`. Set `MAPHARNESS_HOME` to choose another directory. Back up your data before upgrading. See [installation and migration (in Chinese)](map/docs/installation.md).

<a id="architecture-overview"></a>

<a id="deepseek-harness-capability-catalog"></a>

<a id="developer-commands"></a>

<a id="documentation"></a>

## How can I check what the assistant did?

The model chooses a tool and the spatial analysis tool performs the calculation. Map Harness records tool calls, results and map changes in the session.

- [Check a map change](map/docs/agent-loop/README.md#observe) by asking the assistant to hide a layer and comparing the layer list before and after.
- [Trace a calculation](map/docs/agent-loop/README.md#trace) by reopening the session and checking which version of the data the tool used.

Developers can explore [map plugins](map/README.md), [spatial tools](map/tools/README.md) and [map controls](map/map-cua/README.md), read about the [underlying architecture](docs/architecture.md) or [write a plugin](docs/user/develop/basic/index.md).

<a id="contributing"></a>

<a id="license"></a>

## Feedback and license

[Report an issue](https://github.com/MicTx/map-harness/issues) with a minimal synthetic example. Remove credentials, real locations and workspace snapshots. See [contributing](CONTRIBUTING.md), the [code of conduct](CODE_OF_CONDUCT.md) and [security reporting](SECURITY.md).

Map Harness uses [PolyForm Noncommercial 1.0.0](LICENSE). Commercial use requires separate written permission. The bundled DeepSeek Harness code retains its MIT license. See [third-party notices](THIRD_PARTY_NOTICES.md).

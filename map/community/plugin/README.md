# Map layers for DeepSeek Harness

English | [中文](README.zh.md)

Plot points, routes and polygons in DSH Web. The latest map appears below the reply. Open the completed steps to revisit earlier maps. This community plugin adds two tools and leaves your existing tools, layout and model settings in place.

## Install

Check the supported DSH versions in [package.json](package.json). In **Plugins → Experimental plugins**, enable **Custom plugin indexes**. Open **Discover**, add the following index, then select **Map layers**. Review the source and commit before installing.

```text
https://raw.githubusercontent.com/MicTx/dsh-plugin-map/main/index.json
```

With Git and pnpm available, you can also use the CLI.

```sh
dsh plugin --profile web add git+https://github.com/MicTx/dsh-plugin-map.git#v0.1.0
dsh web
```

To uninstall, run `dsh plugin --profile web remove dsh-plugin-map` and restart Web.

## Try a map

> Use map_view to draw a route through [120.137,30.250], [120.150,30.255] and [120.157,30.247]. Put the three stops on a separate point layer and tell me the route length in km.

Select a layer to hide or show it. Drag to pan. With the map focused, use arrow keys to pan, + and − to zoom and Home to fit the layers. The map uses a geographic grid and downloads no background tiles. Each result is independent. Ask for a new map with the desired layers to change the data.

- `map_view` takes up to 8 named layers, 200 features and 2,000 positions in total. Each layer has a unique `name` and a `features` array of GeoJSON Features. Use Point, LineString or Polygon with WGS 84 [longitude, latitude] pairs and just `properties.name`. Lengths and areas are spherical estimates. Use simple closed polygons with disjoint interior holes away from the poles. The tool does not check for self-intersections.
- `map_search` searches names in supplied points by default. Try `{"query":"Pier","points":[{"name":"East Pier","coordinates":[120.137,30.25]}]}`.

## Data and optional search

Local map operations need no map key. Your prompt, tool arguments and results can enter DSH session history and model requests. Use only coordinates you intend to share with your configured model.

For online searches only, supply your own Tianditu service key through the host environment variable `DSH_PLUGIN_MAP_TIANDITU_KEY` before starting DSH. Keep it out of messages and files. With this key enabled, calls with `provider: "tianditu"` send the query and key to Tianditu over HTTPS. The tool returns up to ten CGCS2000 points for approximate display. Unset the variable and restart to disable online lookup. Model credentials stay with DSH.

[PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0/). Commercial use requires separate written permission.

# How do you check what the agent did?

English | [中文](README.zh.md)

In the [site selection exercise](../first-analysis/README.md), the east site sits directly on top of a population point. You ask the agent to hide the east site. A dot is still there. Did the action fail?

Check the layer list first. If the east layer is hidden and population is still visible, the dot could be a settlement. Open the population table, find `east-1` and check its coordinates and population of 200. Each observation rules out one explanation.

<a id="observe"></a>

## Observe before and after an action

Try this after adding the three layers to a map session.

> List each layer and whether it is visible. Hide only the east site layer. Keep population visible. Read the map state again and tell me what changed. If you cannot identify the east layer, stop and ask me.

The map profile gives Computer Use one target, the current session map. The model can choose different tools for a task. To evaluate the result, match each claim to the observation that can support it.

| Question | Evidence | What remains unknown |
| --- | --- | --- |
| Which layer is visible? | The map outline, element IDs and snapshot ID from `getState` | Whether the symbols overlap on screen |
| What was drawn? | A viewport image from `screenshot`, interpreted by an image-capable model | How many residents a symbol represents |
| Which site serves more people? | Completed analysis, population field and denominator | Whether a different network would give the same ranking |

A click returning `dispatched: true` tells you the action was sent. Check the layer state again to confirm the change. Moving the map between steps can invalidate an element action. On `STALE_SNAPSHOT`, get a fresh observation. If you have taken manual control, the agent should stop.

[Map controls](../../map-cua/README.md) · [Revision checks in the session ports](../../map-cua/src/ports.ts)

<a id="trace"></a>

## Trace a request to a record

A model can propose comparing two sites. Carrying out that plan takes a data version, a computation, a way to handle failure and a route back to the conversation. The **harness** is the runtime that coordinates this work. Map Harness plugs spatial tools, a map interface and a resource catalog into DeepSeek Harness.

Follow one computation in the [site selection test](../../tools/tests/facility-decision.spec.mjs). The table omits styling and UI events. An interactive model may choose a different sequence.

| Step | Value you can inspect | Question it answers |
| --- | --- | --- |
| [Register data](../../tools/src/catalog-tools.ts) with `catalog_register` | `resource.ref` | Which population and facility versions did the run use? |
| [Submit and inspect](../../tools/src/run-tools.ts) with `run_submit` → `run_get` | `run_id`, status, counts and limitations | Did the job finish? Which method ran? |
| [Compare options](../../tools/src/decision-model-tools.ts) with `scenario_compare` | `top_id`, ranks and rejection reasons | Why did east win? Why was the third option unranked? |
| [Save the map](../../tools/src/catalog-tools.ts) with `map_save` | Map revision, `confirmed_refs` and `session_flush` | Which map revision was saved? Did the session log flush? |

Look closely at the third step. The comparison tool accepts a served count for each candidate. The test passes in 150 and 200 from the preceding jobs. An incorrect count from a model can produce a valid ranking of the wrong inputs. Compare both job results with the values submitted for ranking.

## What survives a restart?

Save the map, close the session and reopen it. Check whether the east layer, population legend and decision still refer to the same inputs. The map container rebuilds layers and views from ordered session events. The catalog stores versioned data. The analysis service stores job results.

The [automated exercise](../first-analysis/README.md#verify) goes further. In a temporary copy, it replaces the population file with an empty collection, then reads the earlier reference. All three records are still there. This checks that the registered version retained its inputs. External basemap pixels, live service responses and newly generated text can still change.

To add an analysis, start with an example you can check by hand. Decide which inputs the tool needs, what evidence it should return and what must stay unchanged on failure. The [map package guide](../../README.md) lists plugin responsibilities. The [runtime architecture](../../../docs/architecture.md) explains how tools, sessions and model requests fit together.

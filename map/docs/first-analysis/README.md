# One service center, three settlements

English | [中文](README.zh.md)

You can build one service center. Would you pick the west side with two settlements or the east side with just one? Make a prediction, then check it with Map Harness. All data in this exercise is synthetic.

[Home](../../../README.md) · [Run the test](#verify) · [How the agent works](../agent-loop/README.md)

## Count people, then compare sites

A dot might stand for a household or an entire community. Open the [population file](../../tools/tests/fixtures/facility-decision/population.geojson). Each record has a location and attributes. The location tells you where the trip starts. The `population` attribute tells you how many people make it.

| Settlement | Residents | West within ten minutes | East within ten minutes |
| --- | ---: | :---: | :---: |
| `west-1` | 100 | Yes | No |
| `west-2` | 50 | Yes | No |
| `east-1` | 200 | No | Yes |

The last two columns reflect the walking grid in this example. Keep the study area fixed so both sites share the same denominator of 350 people. West serves 100 + 50 = 150 people, or 42.9%. East serves 200 people, or 57.1%. **Choosing east reaches 50 more people.**

How many settlements does each site reach? East reaches one and west reaches two. Agree on the unit before choosing a site.

## Who can get there in ten minutes?

Picture a settlement and a service center on opposite banks of a river. Moving the nearest bridge upstream leaves a circle around the center unchanged, but it can lengthen the walk. A straight-line buffer answers a different question from a walking catchment.

There is no real bridge in the test. It uses a [reproducible grid](../../spatial-accessibility/src/network.ts), walking at midday and a ten-minute cutoff. Each site can serve 1,000 people, so capacity does not affect this result. The basemap supplies visual context.

For a real project, check the population date, coordinate reference system, entrances, access restrictions and network version. If the only measurement available is straight-line distance, report it as distance. A circle alone cannot establish a ten-minute walk.

## What if the budget drops to 5?

[West](../../tools/tests/fixtures/facility-decision/west.geojson) costs 5 and [east](../../tools/tests/fixtures/facility-decision/east.geojson) costs 6 in the same units. The test adds a hypothetical option that claims to serve all 350 people at a cost of 20. It exercises the budget rule. There is no third network calculation.

| Budget | Excluded before ranking | Winner by population served |
| ---: | --- | --- |
| 10 | The option costing 20 | East, 200 people |
| 5 | East and the option costing 20 | West, 150 people |

The first row is the repository test. The second is a thought experiment. The walking results stay fixed while eligibility changes. Even with zero weight for cost in the score, the budget still rules out unaffordable options.

<a id="verify"></a>

## Reproduce the result without a model

Complete the build in the [source instructions](../../../README.md#run-from-source), then run this command from the repository root. You do not need a running Web server, model credentials or recorded sessions.

```sh
node --test --experimental-strip-types --test-name-pattern="measured coverage|missing data" map/tools/tests/facility-decision.spec.mjs
```

Expect two passes and zero failures. A successful run does not print the population counts. Search the [test source](../../tools/tests/facility-decision.spec.mjs) for `assertCoverage` and `top_id` to see the checks on counts, denominator and ranking.

1. The first test registers data, runs both catchments, compares options, styles the map and reopens the saved session. It deliberately tries 350 for west and checks that the assertion rejects it.
2. The second test checks how missing files, cancellation, invalid extents and revoked access prevent a result from being published.

## Try it in a conversation

Copy the three GeoJSON files from the [sample directory](../../tools/tests/fixtures/facility-decision) into an empty folder outside the repository. Start the Web service, configure a model, add that folder as a workspace and start a map conversation. Begin with a task you can inspect directly.

> Import population.geojson, west.geojson and east.geojson as separate layers. Style the settlements by population. List the population of each settlement, the cost of each site and the total population. Stop before ranking the sites or calling an external routing service.

Open the population layer’s attribute table and check that its three rows add up to 350. Both candidate sites coincide with population points. If you cannot see three settlements, hide the site layers and check the table again. **This step checks the inputs.** Walking coverage still needs the network calculation above.

What can yesterday’s map tell you after you replace the source file? The next guide follows [the session record](../agent-loop/README.md) to find out.

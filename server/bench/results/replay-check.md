| Backend | Test | Result | Detail |
|---|---|:---:|---|
| agent-browser | record: login + filters worked | pass | filters={"commodity":"Wheat","region":"GCC"}, 6 rows |
| agent-browser | trace recorded with locators | pass | browser_navigate, browser_fill→textbox "Username", browser_fill→textbox "Password", browser_click→button "Sign in", browser_select→combobox "Region", browser_select→combobox "Commodity", browser_click→button "Apply filter" |
| agent-browser | password not in trace file | pass | stores {{PASSWORD}} placeholder only |
| agent-browser | replay v1 (unchanged site) | pass | replayed, 0 LLM calls, correct filters |
| agent-browser | replay v2 (options reordered, Reset button inserted) | pass | replayed with re-resolved refs, correct data; with the old raw-ref replay, the recorded "Apply filter" ref would now hit: - button "Reset" [ref=e8] |
| agent-browser | replay v3 ("Apply filter" renamed "Search") | pass | Replay stopped: button "Apply filter" is no longer on the page. → fell back to LLM |
| agent-browser | replay v4 (site applies wrong region) | pass | Replay result rejected: result.filters.region is "Africa", expected "GCC" → fell back to LLM |
| agent-browser | password never on a command line | pass | 130 agent-browser commands checked |
| mcp-curated | record: login + filters worked | pass | filters={"region":"GCC","commodity":"Wheat"}, 6 rows |
| mcp-curated | trace recorded with locators | pass | browser_navigate, browser_type→textbox "Username", browser_type→textbox "Password", browser_click→button "Sign in", browser_select_option→combobox "Region", browser_select_option→combobox "Commodity", browser_click→button "Apply filter" |
| mcp-curated | password not in trace file | pass | stores {{PASSWORD}} placeholder only |
| mcp-curated | replay v1 (unchanged site) | pass | replayed, 0 LLM calls, correct filters |
| mcp-curated | replay v2 (options reordered, Reset button inserted) | pass | replayed with re-resolved refs, correct data; with the old raw-ref replay, the recorded "Apply filter" ref would now hit: - button "Reset" [ref=e16] |
| mcp-curated | replay v3 ("Apply filter" renamed "Search") | pass | Replay stopped: button "Apply filter" is no longer on the page. → fell back to LLM |
| mcp-curated | replay v4 (site applies wrong region) | pass | Replay result rejected: result.filters.region is "Africa", expected "GCC" → fell back to LLM |

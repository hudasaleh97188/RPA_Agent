| Approach | LLM turns | Tools | Tool schemas / turn | Biggest page state | Agent prompt | Agent output | Inner LLM | **Total** | vs mcp-full | Data correct |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|:---:|
| mcp-full | 5 | 27 | 4,400 | 5,077 | 53,132 | 1,451 | 0 | **54,583** | 0% less | yes |
| mcp-curated | 5 | 16 | 2,384 | 5,077 | 43,052 | 1,451 | 0 | **44,503** | 18% less | yes |
| mcp-curated (no eval) | 4 | 16 | 2,384 | 5,077 | 32,300 | 1,344 | 0 | **33,644** | 38% less | yes |
| mcp-minimal (no eval) | 4 | 6 | 831 | 5,077 | 26,088 | 1,344 | 0 | **27,432** | 50% less | yes |
| agent-browser | 5 | 9 | 646 | 3,155 | 18,479 | 1,441 | 0 | **19,920** | 64% less | yes |
| stagehand, 1st run | 5 | 6 | 460 | 1,272 | 6,251 | 1,366 | 17,307 | **24,924** | 54% less | n/a (mock) |
| stagehand, 2nd run (action cache) | 5 | 6 | 460 | 1,272 | 6,251 | 1,366 | 7,977 | **15,594** | 71% less | n/a (mock) |
| replay (mcp-curated), 2nd+ run | 0 | 0 | 0 | 0 | 0 | 0 | 0 | **0** | 100% less | yes |
| replay (agent-browser), 2nd+ run | 0 | 0 | 0 | 0 | 0 | 0 | 0 | **0** | 100% less | yes |

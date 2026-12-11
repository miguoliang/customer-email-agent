import type { AgentModel, ModelInput, ModelTurn } from "./types.ts";

function lastResult(input: ModelInput, tool: string): string | undefined {
  for (let index = input.history.length - 1; index >= 0; index -= 1) {
    const item = input.history[index];
    if (item.action.tool === tool) return item.result;
  }
  return undefined;
}

function used(input: ModelInput, tool: string): boolean {
  return input.history.some((item) => item.action.tool === tool);
}

function sourcePathFromSearch(result: string): string {
  const line = result.split("\n").find((entry) => entry.includes("src/"));
  if (!line) return "src/coupon.js";
  return line.split(":")[0] ?? "src/coupon.js";
}

export function createDemoModel(): AgentModel {
  return {
    name: "demo",
    async choose(input: ModelInput): Promise<ModelTurn> {
      if (!used(input, "search_code")) {
        return {
          thought: "Search the sample repo for the coupon named in the email.",
          action: {
            tool: "search_code",
            args: { query: "SAVE10" },
            purpose: "Find the code behind the reported SAVE10 bug.",
          },
        };
      }

      if (!used(input, "read_file")) {
        const search = lastResult(input, "search_code") ?? "";
        return {
          thought: "Read the source file that mentions SAVE10.",
          action: {
            tool: "read_file",
            args: { path: sourcePathFromSearch(search) },
            purpose: "Inspect the reported coupon bug.",
          },
        };
      }

      const testRuns = input.history.filter((item) => item.action.tool === "run_tests");
      if (testRuns.length === 0) {
        return {
          thought: "Run the tests to confirm the reported failure.",
          action: {
            tool: "run_tests",
            args: {},
            purpose: "Verify the reported SAVE10 bug.",
          },
        };
      }

      const source = lastResult(input, "read_file") ?? "";
      const edited = used(input, "edit_file");
      if (!edited && source.includes("subtotal + Math.round(subtotal * 0.1)")) {
        return {
          thought: "SAVE10 adds 10 percent. The email says it should take 10 percent off.",
          action: {
            tool: "edit_file",
            args: {
              path: "src/coupon.js",
              oldText: "return subtotal + Math.round(subtotal * 0.1);",
              newText: "return subtotal - Math.round(subtotal * 0.1);",
            },
            purpose: "Fix the reported SAVE10 total so the coupon subtracts 10 percent.",
          },
        };
      }

      if (edited && testRuns.length < 2) {
        return {
          thought: "Run the tests again to verify the fix.",
          action: {
            tool: "run_tests",
            args: {},
            purpose: "Verify the SAVE10 fix.",
          },
        };
      }

      const latestTests = testRuns.at(-1)?.result ?? "";
      if (latestTests.startsWith("exitCode: 0")) {
        return {
          thought: "Tests passed. Draft a reply and leave it unsent.",
          action: {
            tool: "draft_reply",
            args: {
              body: [
                "Hi Ada,",
                "",
                "SAVE10 was adding 10 percent to the checkout total. It now subtracts 10 percent, so an order of 100 becomes 90.",
                "The coupon tests pass after this change.",
                "",
                "This reply is a draft and has not been sent.",
                "",
                "Support",
              ].join("\n"),
            },
            purpose: "Draft a reply confirming the SAVE10 fix.",
          },
        };
      }

      return {
        thought: "The tests still fail. Read the coupon source again.",
        action: {
          tool: "read_file",
          args: { path: "src/coupon.js" },
          purpose: "Inspect the reported coupon bug again.",
        },
      };
    },
  };
}

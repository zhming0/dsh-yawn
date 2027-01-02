import { useId, useState, type CSSProperties } from "react";

import {
  IconSearchOutlineRegular,
  Input,
  SegmentedControl,
  Switch,
} from "@deepseek-ai/dsh-client-ui-primitives";

import { dialogErrorStyle } from "../shared/settings-page-style.js";
import { ErrorLine, SmallButton } from "../shared/settings-ui.js";
import type { McpToolChange } from "../../mcp/mcp-changes.js";
import { filterMcpTools, type McpToolFilter } from "./mcp-tool-filter.js";

/** CSS class that gives the tools dialog room for a searchable list. */
export const MCP_TOOLS_MODAL_CLASS = "dsh-yawn-mcp-tools-modal";
const MCP_TOOL_SEARCH_CLASS = "dsh-yawn-mcp-tool-search";

/** The wrapper rule `Modal` and `Input` cannot express as inline styles. */
export const MCP_TOOLS_STYLE =
  `.${MCP_TOOLS_MODAL_CLASS}.${MCP_TOOLS_MODAL_CLASS}{width:min(640px,100%);max-height:100%}` +
  `.${MCP_TOOLS_MODAL_CLASS} .${MCP_TOOL_SEARCH_CLASS}{flex:1;min-width:0}`;

interface McpToolPickerProps {
  tools: readonly string[];
  disabledTools: readonly string[];
  pending: boolean;
  error?: string | undefined;
  autoFocusSearch?: boolean;
  toggleLabel?: (tool: string) => string;
  onChange: (changes: McpToolChange[]) => void;
}

/**
 * Searchable, filterable tool list for servers that may advertise dozens of
 * tools. Individual switches and bulk actions share the same immediate-save
 * path; the caller owns persistence and updates `disabledTools` when it lands.
 */
export function McpToolPicker({
  tools,
  disabledTools,
  pending,
  error,
  autoFocusSearch = false,
  toggleLabel,
  onChange,
}: McpToolPickerProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<McpToolFilter>("all");
  const filterId = useId();
  const disabled = new Set(disabledTools);
  const enabledCount = tools.filter((tool) => !disabled.has(tool)).length;
  const visible = filterMcpTools(tools, disabled, query, filter);
  const visibleDisabled = visible.filter((tool) => disabled.has(tool));
  const visibleEnabled = visible.filter((tool) => !disabled.has(tool));
  const hasActiveFilter = query.trim() !== "" || filter !== "all";
  const labelFor = toggleLabel ?? ((tool: string) => `Enable ${tool}`);

  const clearFilters = () => {
    setQuery("");
    setFilter("all");
  };

  const changesForShown = (enabled: boolean): McpToolChange[] =>
    visible
      .filter((tool) => !disabled.has(tool) !== enabled)
      .map((tool) => ({ tool, enabled }));

  return (
    <div style={rootStyle}>
      <div style={toolbarStyle}>
        <Input
          className={MCP_TOOL_SEARCH_CLASS}
          type="search"
          aria-label="Filter tools by name"
          placeholder="Filter tools…"
          autoComplete="off"
          spellCheck={false}
          icon={<IconSearchOutlineRegular size={16} />}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          {...(autoFocusSearch ? { "data-modal-autofocus": true } : {})}
        />
        <SegmentedControl
          id={`dsh-yawn-mcp-tool-filter-${filterId}`}
          label="Show tools"
          value={filter}
          options={[
            { value: "all", label: "All" },
            { value: "enabled", label: "Enabled" },
            { value: "disabled", label: "Disabled" },
          ]}
          onChange={setFilter}
        />
      </div>
      <div style={summaryRowStyle}>
        <span style={summaryStyle}>
          {enabledCount} of {tools.length} enabled
          {visible.length === tools.length ? "" : ` · ${visible.length} shown`}
          {pending ? " · Saving…" : ""}
        </span>
        <span style={bulkActionsStyle}>
          <SmallButton
            label="Enable shown"
            disabled={pending || visibleDisabled.length === 0}
            title="Enable the tools shown below"
            onClick={() => onChange(changesForShown(true))}
          />
          <SmallButton
            label="Disable shown"
            disabled={pending || visibleEnabled.length === 0}
            title="Disable the tools shown below"
            onClick={() => onChange(changesForShown(false))}
          />
        </span>
      </div>
      {error !== undefined ? (
        <ErrorLine message={error} style={dialogErrorStyle} />
      ) : null}
      {visible.length === 0 ? (
        <div style={emptyStyle}>
          <span>No tools match the current filter.</span>
          {hasActiveFilter ? (
            <SmallButton
              label="Clear filters"
              onClick={clearFilters}
              disabled={pending}
            />
          ) : null}
        </div>
      ) : (
        <ul style={toolListStyle} aria-label="Tools">
          {visible.map((tool) => {
            const toolEnabled = !disabled.has(tool);
            return (
              <li key={tool} style={toolRowStyle}>
                <span
                  style={{
                    ...toolNameStyle,
                    color: toolEnabled
                      ? undefined
                      : "var(--dsw-alias-label-caption)",
                  }}
                  title={tool}
                >
                  {tool}
                </span>
                <Switch
                  checked={toolEnabled}
                  onChange={(next) => onChange([{ tool, enabled: next }])}
                  label={labelFor(tool)}
                  title={toolEnabled ? "Enabled" : "Disabled"}
                  disabled={pending}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const rootStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 8,
  minWidth: 0,
};

const toolbarStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  minWidth: 0,
};

const summaryRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  flexWrap: "wrap",
};

const summaryStyle: CSSProperties = {
  fontSize: 12,
  lineHeight: 1.5,
  color: "var(--dsw-alias-label-tertiary)",
};

const bulkActionsStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 2,
  marginLeft: "auto",
};

const emptyStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  minHeight: 64,
  padding: "10px 12px",
  border: "1px dashed var(--dsw-alias-border-l2)",
  borderRadius: 8,
  fontSize: 12,
  color: "var(--dsw-alias-label-tertiary)",
};

const toolListStyle: CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: "4px 10px",
  maxHeight: "min(420px, 42vh)",
  overflowY: "auto",
  border: "1px solid var(--dsw-alias-border-l2)",
  borderRadius: 8,
  background: "var(--dsw-alias-bg-layer-1)",
};

const toolRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  minHeight: 34,
  padding: "2px 0",
};

const toolNameStyle: CSSProperties = {
  minWidth: 0,
  fontFamily: "var(--dsw-font-mono, ui-monospace, monospace)",
  fontSize: 12,
  lineHeight: 1.6,
  color: "var(--dsw-alias-label-secondary)",
  overflowWrap: "anywhere",
};

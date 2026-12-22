import { SchemaNode } from './types';

/** A node that is on show, with what `role="treeitem"` needs to say about it. */
export interface SchemaTreeItem {
  readonly node: SchemaNode;
  /** The item it is under. */
  readonly parent: SchemaTreeItem | undefined;
  /** How deep it is, from 1. */
  readonly level: number;
  /** Its place among its siblings, from 1, and how many there are. */
  readonly position: number;
  readonly siblings: number;
  /** `undefined` for a node with nothing under it. */
  readonly expanded: boolean | undefined;
}

/** Lists the nodes that are on show, in order: those whose parents are all expanded. */
export function toItems(
  nodes: readonly SchemaNode[],
  isExpanded: (node: SchemaNode) => boolean,
  parent?: SchemaTreeItem,
): SchemaTreeItem[] {
  return nodes.flatMap((node, index) => {
    const expanded = node.children.length > 0 ? isExpanded(node) : undefined;
    const item: SchemaTreeItem = {
      node,
      parent,
      level: (parent?.level ?? 0) + 1,
      position: index + 1,
      siblings: nodes.length,
      expanded,
    };
    return expanded
      ? [item, ...toItems(node.children, isExpanded, item)]
      : [item];
  });
}

/**
 * Keeps the nodes whose name has the text in it, with everything under them, and the parents
 * that lead to them. `leads` holds the ids of those parents, to expand them.
 */
export function filterNodes(
  nodes: readonly SchemaNode[],
  text: string,
): { nodes: readonly SchemaNode[]; leads: ReadonlySet<string> } {
  const leads = new Set<string>();
  const wanted = text.trim().toLowerCase();
  if (!wanted) return { nodes, leads };

  const keep = (node: SchemaNode): SchemaNode[] => {
    const children = node.children.flatMap(keep);
    if (children.length > 0) leads.add(node.id);
    if (node.name.toLowerCase().includes(wanted)) return [node];
    return children.length > 0 ? [{ ...node, children }] : [];
  };
  return { nodes: nodes.flatMap(keep), leads };
}

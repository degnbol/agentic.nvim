import { type Document, isMap, isScalar, isSeq, type Node } from "yaml";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const isObject = (v: unknown): v is Record<string, Json> => typeof v === "object" && v !== null && !Array.isArray(v);
const idOf = (v: unknown): unknown => (isObject(v) ? v.id : undefined);

/**
 * Makes `doc` hold `value` by editing its nodes in place, so the comments and
 * key order of unchanged parts survive: changed scalars get the new value,
 * map keys and sequence items are added and removed. A sequence item matches
 * an existing item by its `id` when it has one, a scalar item by value, and
 * other items by position. New map keys go after the existing ones. Sequence
 * items take the order of `value`.
 *
 * @param doc The document to edit.
 * @param value A JSON value.
 */
export function applyValue(doc: Document, value: unknown): void {
  doc.contents = merge(doc, doc.contents as Node | null, value as Json) as typeof doc.contents;
}

/**
 * Returns `node` edited in place to hold `value`, or a new node when the
 * kinds differ.
 *
 * @param doc The document that creates new nodes.
 * @param node The existing node, if any.
 * @param value A JSON value.
 */
function merge(doc: Document, node: Node | null | undefined, value: Json): Node {
  if (isObject(value) && isMap(node)) {
    for (const pair of [...node.items]) {
      const key = isScalar(pair.key) ? pair.key.value : pair.key;
      if (typeof key !== "string" || value[key] === undefined) node.delete(pair.key);
    }
    for (const [key, item] of Object.entries(value))
      if (item !== undefined) node.set(key, merge(doc, node.get(key, true) as Node | undefined, item));
    return node;
  }
  if (Array.isArray(value) && isSeq(node)) {
    const unused = [...node.items] as Node[];
    // yaml attaches a comment above the first item to the sequence; it belongs to the item.
    if (node.commentBefore && unused[0]) {
      unused[0].commentBefore = [node.commentBefore, unused[0].commentBefore].filter(Boolean).join("\n");
      node.commentBefore = undefined;
    }
    node.items = value.map((item, i) => {
      const match =
        idOf(item) !== undefined ? unused.find((n) => isMap(n) && n.get("id") === idOf(item))
        : isObject(item) || Array.isArray(item) ? unused.find((n) => n === node.items[i])
        : unused.find((n) => isScalar(n) && n.value === item);
      if (match) unused.splice(unused.indexOf(match), 1);
      return merge(doc, match, item);
    });
    return node;
  }
  if (!isObject(value) && !Array.isArray(value) && isScalar(node)) {
    node.value = value;
    return node;
  }
  return doc.createNode(value);
}

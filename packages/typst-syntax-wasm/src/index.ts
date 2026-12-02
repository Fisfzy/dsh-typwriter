// A Lezer Parser backed by Typst's own parser, compiled to wasm (see ../src/lib.rs).
//
// The wasm hands back ONE flat Uint32Array per parse in Lezer's documented `Tree.build` buffer
// format, so every parse produces a fresh, immutable Tree through the supported constructor. That
// is the whole reason this exists rather than codemirror-lang-typst, which reinterprets the wasm's
// output object as a Tree and then mutates it in place — trees are shared between editor states,
// and a mutated one describes a document its own state no longer contains.
import { NodeSet, NodeType, Parser, Tree, TreeBuffer } from '@lezer/common';
import type { BufferCursor, Input, NodePropSource, PartialParse, TreeFragment } from '@lezer/common';
import { TypstSyntax } from '../pkg/texpile_typst_syntax_wasm.js';

export { typstHighlight } from './highlight.js';
export { parseTypstMath, hasTypstError, type TypstMathNode } from './mathTree.js';

export class TypstParser extends Parser {
	/** the wasm parser, kept across parses so Source::replace can reparse incrementally */
	private syntax: TypstSyntax | null = null;
	private nodeSet: NodeSet;
	/** how many node types nodeSet currently covers; the wasm table only ever grows */
	private known = 0;
	private topType: NodeType;

	private readonly props: readonly NodePropSource[];
	/** the text parsed before the document's own, left out of the tree */
	private prefix = '';
	/** the last tree's top-level nodes, built in runs of the wasm tree's root children */
	private chunks: Chunk[] | null = null;

	/**
	 * `props` are the NodeProp sources to hang on every node type — a styleTags map for
	 * highlighting, a foldNodeProp for folding, and so on. Variadic because those come from
	 * different layers: highlighting is a Lezer concern this package can supply itself, while
	 * folding is a CodeMirror one and belongs to whoever is embedding the editor.
	 */
	constructor(...props: NodePropSource[]) {
		super();
		this.props = props;
		// index 0 is Lezer's NodeType.none, by contract
		this.nodeSet = new NodeSet([NodeType.none]);
		this.topType = NodeType.none;
	}

	/**
	 * Grow the NodeSet to cover every type the wasm has named so far.
	 *
	 * Ids are stable for the parser's lifetime (the Rust side never renumbers), so extending is
	 * always additive and trees built against an earlier, shorter set stay valid.
	 */
	private syncNodeSet(syntax: TypstSyntax): boolean {
		const names = syntax.node_names();
		const list = names ? names.split('\n') : [];
		if (list.length === this.known && this.topType !== NodeType.none) return false;
		// Slot 0 is the TOP type, not NodeType.none: Tree.build resolves topID 0 through this
		// array, and a `none` top gives every tree a typeless root — which silently breaks
		// anything keyed on the top node's props, most visibly languageDataAt (commentTokens,
		// so Mod-/) finding no language data at all.
		if (this.topType === NodeType.none) {
			this.topType = NodeType.define({ name: syntax.top_name(), id: 0, top: true });
		}
		const types: NodeType[] = [this.topType];
		list.forEach((name, i) => {
			types.push(NodeType.define({ name, id: i + 1, top: false }));
		});
		this.nodeSet = new NodeSet(types).extend(...this.props);
		this.known = list.length;
		return true;
	}

	/**
	 * A parser for text that is code (the argument of a call): it is read as if a hash stood before it, which the tree
	 * leaves out, so `0.9 * 3.25in` is arithmetic and not strong text.
	 */
	forCode(): this {
		this.prefix = '#';
		return this;
	}

	/** Drop all parser state. Required when the editor's document is replaced wholesale. */
	reset(): void {
		this.syntax?.free();
		this.syntax = null;
		this.chunks = null;
		this.known = 0;
		this.nodeSet = new NodeSet([NodeType.none]);
	}

	private parseText(own: string): Tree {
		const text = this.prefix + own;
		if (!this.syntax) {
			this.syntax = new TypstSyntax(text);
		} else {
			// Source::replace diffs old against new down to a single edit and reparses only that,
			// which is why this class needs no change tracking of its own. Handing it the whole text
			// each time is what makes desync structurally impossible.
			this.syntax.set_text(text);
		}
		return this.prefix ? this.build(this.syntax, own.length) : this.reuse(this.syntax, own.length);
	}

	private build(syntax: TypstSyntax, length: number): Tree {
		const buffer = syntax.buffer();
		// each node is [type, from, to, size]: the prefix's bytes are not the document's
		if (this.prefix)
			for (let i = 0; i < buffer.length; i += 4) for (const at of [1, 2]) buffer[i + at] = Math.max(0, buffer[i + at] - this.prefix.length);
		this.syncNodeSet(syntax);
		return Tree.build({
			buffer: new WasmBufferCursor(buffer, buffer.length),
			nodeSet: this.nodeSet,
			topID: 0,
			length
		});
	}

	/**
	 * The new tree from the old one: only the runs of root children holding one the wasm walked
	 * again are built, and the others keep the old tree's nodes, which hold their offsets relative
	 * to themselves. Runs are built apart so that no node `Tree.build` makes straddles two of
	 * them. When node types are added, everything is built again: kept nodes belong to the
	 * older set.
	 */
	private reuse(syntax: TypstSyntax, length: number): Tree {
		const [head, tail, count] = syntax.update();
		const old = this.syncNodeSet(syntax) ? null : this.chunks;
		let chunks: Chunk[];
		if (!old?.length) chunks = this.chunk(syntax, 0, count);
		else {
			const total = old.reduce((n, c) => n + c.count, 0);
			const last = Math.min(Math.max(head + 1, total - tail), total);
			let first = 0;
			let from = 0;
			while (from + old[first].count <= Math.min(head, total - 1)) from += old[first++].count;
			let end = first;
			let to = from;
			while (to < last) to += old[end++].count;
			chunks = [...old.slice(0, first), ...this.chunk(syntax, from, to + count - total), ...old.slice(end)];
		}
		this.chunks = chunks;
		const nodes: (Tree | TreeBuffer)[] = [];
		const positions: number[] = [];
		let at = 0;
		for (const c of chunks) {
			for (let i = 0; i < c.nodes.length; i++) {
				nodes.push(c.nodes[i]);
				positions.push(at + c.positions[i]);
			}
			at += c.length;
		}
		return new Tree(this.nodeSet.types[0], nodes, positions, length);
	}

	/** root children `from..to`, built in runs of `CHUNK` */
	private chunk(syntax: TypstSyntax, from: number, to: number): Chunk[] {
		const out: Chunk[] = [];
		for (let at = from; at < to; at += CHUNK) {
			const count = Math.min(CHUNK, to - at);
			const span = syntax.span(at, at + count);
			const n = span.length - 1;
			const { children, positions, length } = Tree.build({
				buffer: new WasmBufferCursor(span, n),
				nodeSet: this.nodeSet,
				topID: 0,
				length: span[n]
			});
			out.push({ count, nodes: children as (Tree | TreeBuffer)[], positions: positions as number[], length });
		}
		return out;
	}

	createParse(input: Input, _fragments: readonly TreeFragment[], ranges: readonly { from: number; to: number }[]): PartialParse {
		// Fragments are deliberately ignored: reuse happens inside Typst's own reparser, keyed on
		// the text, not on Lezer's fragment bookkeeping. Mixing the two would mean two independent
		// notions of "what changed" that have to agree.
		const to = ranges.length ? ranges[ranges.length - 1].to : input.length;
		const text = input.read(0, to);
		let done = false;
		const self = this;
		return {
			get parsedPos() {
				return done ? to : 0;
			},
			stoppedAt: null,
			stopAt() {
				/* the parse is atomic: there is no partial state to stop in */
			},
			advance(): Tree | null {
				if (done) return null;
				done = true;
				return self.parseText(text);
			}
		};
	}
}

/** how many root children are built together: few enough that rebuilding one run is cheap */
const CHUNK = 64;

interface Chunk {
	/** root children it covers */
	count: number;
	nodes: (Tree | TreeBuffer)[];
	positions: number[];
	length: number;
}

/**
 * Lezer's own cursor over a flat buffer, for the wasm's Uint32Array as it comes. `Tree.build`
 * takes only a plain array as a buffer, and copying the document's quarter million entries into
 * one cost more than the parse.
 */
class WasmBufferCursor implements BufferCursor {
	constructor(
		private readonly buffer: Uint32Array,
		public pos: number
	) {}
	get id(): number {
		return this.buffer[this.pos - 4];
	}
	get start(): number {
		return this.buffer[this.pos - 3];
	}
	get end(): number {
		return this.buffer[this.pos - 2];
	}
	get size(): number {
		return this.buffer[this.pos - 1];
	}
	next(): void {
		this.pos -= 4;
	}
	fork(): BufferCursor {
		return new WasmBufferCursor(this.buffer, this.pos);
	}
}

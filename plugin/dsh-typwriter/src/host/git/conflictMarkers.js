// 文件里是否还留着合并双方改了同一处时 git 画的标记。
// 编辑器那边有完整的解析（apps/texpile-editor/src/lib/workspace/scm/conflictMarkers.ts）；这一侧只需要
// 回答有或没有，而且和 VS Code 判定一个文件算不算已解决是一个标准：只要还剩任何一行标记——
// `<<<<<<< `、`>>>>>>> `、diff3 的 `|||||||`、或单独一行 `=======`——按行读，不管换行符是什么。
// 只删掉一个标记块的第一行，以前会被当成已经选好了，剩下的部分进了版本——多出来的 ======= 会印在 PDF 里。

const MARKER = /^<{7}\s|^={7}$|^>{7}\s|^\|{7}(\s|$)/;
const DIVIDER = /^={7}$/;

/**
 * 每一方都有单独一行 ======= 压在下面的那一行：Markdown 的标题和它的下划线
 * @param {string} text
 * @returns {string[]}
 */
function headingsIn(text) {
	const lines = text.split(/\r\n|\r|\n/);
	return lines.flatMap((line, i) => (i > 0 && DIVIDER.test(line) && lines[i - 1].trim() ? [lines[i - 1]] : []));
}

/**
 * `sides`：合并双方各自那个版本的文件。单独一行 ======= 上面那一行，只要有一方也把它压在下面，
 * 那就是作者自己的，是标题的下划线
 * @param {string} text
 * @param {string[]} [sides]
 * @returns {boolean}
 */
export function hasConflictMarkers(text, sides = []) {
	if (!text.includes('<<<<<<<') && !text.includes('=======') && !text.includes('>>>>>>>') && !text.includes('|||||||')) return false;
	const headings = new Set(sides.flatMap(headingsIn));
	const lines = text.split(/\r\n|\r|\n/);
	return lines.some((line, i) => MARKER.test(line) && !(DIVIDER.test(line) && i > 0 && headings.has(lines[i - 1])));
}

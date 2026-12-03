import type { Command } from 'prosemirror-state';
import { addColumnAfter, addColumnBefore, deleteColumn, selectedRect } from 'prosemirror-tables';
import { tableColumnSpec } from '../plugins/table/save/tableSerializer';
import { arraySpec, setTableColumnsInTransaction, visualWidths } from './tableColumns';

function withColumnTracks(command: Command, edit: 'before' | 'after' | 'delete'): Command {
	return (state, dispatch, view) =>
		command(
			state,
			dispatch &&
				((tr) => {
					const { table, tableStart, map, left, right } = selectedRect(state);
					const spec = tableColumnSpec(table);
					const tracks = visualWidths(spec, map.width);
					if (tracks) {
						if (edit === 'delete') tracks.splice(left, right - left);
						else tracks.splice(edit === 'before' ? left : right, 0, tracks.some((track) => track.endsWith('fr')) ? '1fr' : 'auto');
						setTableColumnsInTransaction(tr, tableStart - 1, /^\d+$/.test(spec) ? String(tracks.length) : arraySpec(tracks));
					}
					dispatch(tr);
				}),
			view
		);
}

export const typstColumnCommands = {
	addColumnBefore: withColumnTracks(addColumnBefore, 'before'),
	addColumnAfter: withColumnTracks(addColumnAfter, 'after'),
	deleteColumn: withColumnTracks(deleteColumn, 'delete')
};

export const MAX_TABLE_SIZE = 10;
export const MAX_TABLE_INPUT_SIZE = 100;

export function validTableDimension(value: number | undefined): value is number {
	return value !== undefined && Number.isInteger(value) && value >= 1 && value <= MAX_TABLE_INPUT_SIZE;
}

export function moveTableSize(row: number, col: number, key: string): [number, number] | null {
	switch (key) {
		case 'ArrowUp':
			return [Math.max(1, row - 1), col];
		case 'ArrowDown':
			return [Math.min(MAX_TABLE_SIZE, row + 1), col];
		case 'ArrowLeft':
			return [row, Math.max(1, col - 1)];
		case 'ArrowRight':
			return [row, Math.min(MAX_TABLE_SIZE, col + 1)];
		case 'Home':
			return [row, 1];
		case 'End':
			return [row, MAX_TABLE_SIZE];
		default:
			return null;
	}
}

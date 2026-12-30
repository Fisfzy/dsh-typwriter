type DoctorReport = {
	platform?: string;
	platformSupported?: boolean;
	blocked?: boolean;
	missing?: string[];
	blockers?: string[];
	vendorDir?: string;
};

// Older Agent bridges wrap the report and return the blocking verdict separately.
type DoctorResult = DoctorReport & { ok?: boolean; report?: DoctorReport | null; error?: string };

type WordExportBridges = {
	texpileNative?: {
		wordExportDoctor?: () => Promise<DoctorResult>;
		wordExportSkillDeployed?: () => Promise<boolean | { deployed?: boolean }>;
	};
	texpileAgent?: {
		wordDoctor?: () => Promise<DoctorResult>;
		wordDeploySkill?: () => Promise<{ ok?: boolean; deployed?: boolean }>;
	};
};

type PromptContext = {
	filePath?: string | null;
	doctor?: DoctorResult | null;
	skillDeployed?: boolean | null;
};

export function buildWordExportPrompt({ filePath, doctor, skillDeployed }: PromptContext): string {
	const report = doctor?.report;
	const platform = report?.platform ?? doctor?.platform;
	const supported = report?.platformSupported ?? doctor?.platformSupported;
	const blocked = doctor?.blocked ?? report?.blocked;
	const vendorDir = report?.vendorDir ?? doctor?.vendorDir;
	const issues = [doctor?.missing, report?.missing, doctor?.blockers, report?.blockers]
		.flat()
		.filter((item): item is string => typeof item === 'string' && !!item.trim());
	const status: string[] = [];
	if (platform) status.push(`platform=${platform}`);
	if (typeof supported === 'boolean') status.push(`platformSupported=${supported}`);
	if (typeof blocked === 'boolean') status.push(`blocked=${blocked}`);
	if (doctor?.ok === false || supported == null || blocked == null) status.push('体检结果不完整，请先复查环境');

	return [
		'请把当前论文导出为 Word（.docx），公式必须是 MathType 对象，禁止 OMML。',
		filePath?.toLowerCase().endsWith('.typ') ? `当前 .typ 文件：${filePath}` : '请先确认项目的 .typ 入口文件。',
		`doctor 体检：${status.join('，')}`,
		issues.length && `缺失或阻塞项：${[...new Set(issues)].join('、')}`,
		vendorDir && `内置脚本目录 vendorDir：${vendorDir}`,
		`l2word-typst skill：${skillDeployed == null ? '部署状态未知，请先确认' : skillDeployed ? '已部署' : '未部署，请先部署'}`,
		'1. 仅支持 Windows，需 Word、MathType、pandoc 和 pywin32。非 Windows、缺件或体检阻塞时，先报告缺失项和原因，停止导出，禁止回退到 OMML。',
		'2. 检查 pandoc -f typst -t latex 输出，修复未解析的 @ref/@eq、空 \\hyperref、残留的 #cite 和缺失的 \\includegraphics 路径。',
		'3. 再按 skill 执行 S1–S5。S4 每落地约 50 个公式报告一次计数，最后运行 verify 并贴出判定卡（OMML 残留必须为 0）。'
	]
		.filter(Boolean)
		.join('\n');
}

// Bound each probe independently so a stalled bridge cannot hide the other result or delay the menu indefinitely.
async function probe<T>(read: () => Promise<T> | undefined): Promise<T | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const timeout = new Promise<undefined>((resolve) => {
			timer = setTimeout(() => resolve(undefined), 1500);
		});
		return await Promise.race([read(), timeout]);
	} catch {
		return undefined;
	} finally {
		clearTimeout(timer);
	}
}

export async function getWordExportPrompt(filePath: string | null): Promise<string> {
	const { texpileNative, texpileAgent } = (typeof window === 'undefined' ? {} : window) as WordExportBridges;
	const [doctor, skillDeployed] = await Promise.all([
		probe(() => texpileNative?.wordExportDoctor?.() ?? texpileAgent?.wordDoctor?.()),
		probe(async () => {
			const skill = await texpileNative?.wordExportSkillDeployed?.();
			const deployed = typeof skill === 'boolean' ? skill : skill?.deployed;
			if (deployed || !texpileAgent?.wordDeploySkill) return deployed;
			const result = await texpileAgent.wordDeploySkill();
			return result?.deployed ?? result?.ok ?? deployed;
		})
	]);
	return buildWordExportPrompt({ filePath, doctor, skillDeployed });
}

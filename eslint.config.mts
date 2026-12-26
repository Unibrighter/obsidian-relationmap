import obsidianmd from 'eslint-plugin-obsidianmd';
import globals from 'globals';
import { globalIgnores, defineConfig } from 'eslint/config';

// 规则和社区目录的自动审核同一套(eslint-plugin-obsidianmd 0.6.0)。审核也扫 vendor/ 和 package.json,这里不排除它们。
// 审核自己的配置见 https://github.com/obsidianmd/eslint-plugin/blob/master/docs/configuration.md#community-plugin-scanner-configuration
export default defineConfig(
	globalIgnores([
		'node_modules',
		'dist',
		'esbuild.config.mjs',
		'version-bump.mjs',
		'versions.json',
		'main.js',
		'package-lock.json',
		'tsconfig.json',
		'example-vaults',
	]),
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
		},
	},
	// 类型信息只给 TS。vendor/ 和 scripts/ 的 JS 不归 tsconfig 管(allowJs 关着),和扫描器一样不带类型信息查
	{
		files: ['**/*.{ts,mts}'],
		languageOptions: {
			parserOptions: {
				projectService: {
					allowDefaultProject: ['eslint.config.mts'],
				},
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
	...obsidianmd.configs.recommended,
	// node 测试和本机脚本:跑在 node 里,不进插件包。node:test 的 test() 返回 Promise 是惯用写法
	{
		files: ['tests/**/*.ts', 'scripts/**/*.mjs'],
		languageOptions: { globals: { ...globals.node } },
		rules: {
			'@typescript-eslint/no-floating-promises': 'off',
		},
	},
);

import { metadata, report } from './deepseek-desktop-metadata.cjs';

report(metadata(process.argv[2], process.argv[3], process.argv[4], process.argv.slice(5)));

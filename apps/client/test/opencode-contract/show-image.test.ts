import { sessionIn } from '../agent-contract';
import { describeShowImage } from '../show-image';
import { enabled, openCode } from './local';

describeShowImage('OpenCode', enabled, (dir, loomTools, onEvent) => openCode().open({ ...sessionIn(dir, onEvent), loomTools }), {
  searchedForTools: () => false,
});

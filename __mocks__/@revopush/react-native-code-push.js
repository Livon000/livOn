/**
 * Manual Jest mock for CodePush. There is no native side in tests: the HOC is
 * a pass-through and the enums/metadata helpers just have to exist.
 */
const codePush = () => Component => Component;

codePush.CheckFrequency = { ON_APP_START: 0, ON_APP_RESUME: 1, MANUAL: 2 };
codePush.InstallMode = {
  IMMEDIATE: 0,
  ON_NEXT_RESTART: 1,
  ON_NEXT_RESUME: 2,
  ON_NEXT_SUSPEND: 3,
};
codePush.getUpdateMetadata = async () => null;
codePush.getCurrentPackage = async () => null;
codePush.sync = async () => 0;

module.exports = codePush;
module.exports.default = codePush;
module.exports.__esModule = true;

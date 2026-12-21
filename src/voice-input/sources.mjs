// Direct, verified runtime downloads. Never evaluate npm lifecycle scripts or import a wrapper from PATH.
import { archiveNames, model } from '../voice/archives.mjs';
export { version, model } from '../voice/archives.mjs';
const weights = {
  name: model + '.tar.bz2', folder: model,
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/' + model + '.tar.bz2',
  bytes: 133895136, digest: 'fa5f63d618e5a01526e275a358bb7772e403f84808a4769fba52cffd8160bf74',
  files: {
    'encoder.int8.onnx': [155278641, '908596dcc137a73b95be908ca55e88caa1b3dbbe8027c171615f4b0609c5eb1e'],
    'decoder.onnx': [11309084, 'a1cbc9eac2d5e3fb6617a218c67ad6daaa7f4e0fd225f08b2c22ab0413c8c257'],
    'joiner.int8.onnx': [2581422, 'aedb7fa697b2ab43f20499826fff7c997eea7d67db77be97769aeeeb726e63b3'],
    'tokens.txt': [58806, 'b818a60878b9aae978cbb8ad594acbd403d76d1af2e31ef4197c84e2dbdba27c'],
  },
};
const platforms = {
  'win-x64': {
    bytes: 9321134, digest: 'c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee',
    files: {
      'onnxruntime_providers_shared.dll': [104960, '551d0e1fe4c227d8542314ba718d52f4379e0c7bfe729a37c59833a884e27b4d'],
      'onnxruntime.dll': [17799168, '7f66f939a881baf4f46a2216496798edf4a1429878b646d12674aa62f27d8a25'],
      'sherpa-onnx-c-api.dll': [5864960, 'a04ecaa783110bb823e712e0b15f9c38382d793e40410ba9350929b6716c07ec'],
      'sherpa-onnx.node': [760320, '8501a425761496a0938d9cb53ee4f012dc69b1dfc4ea26c8fabac1dbf5d785fd'],
    },
  },
  'win-arm64': {
    bytes: 8901508, digest: '726746f2ffb97df9586a8be2ef2f188d387ab33476486e5585fb612e6077bd19',
    files: {
      'onnxruntime_providers_shared.dll': [104448, '05fb0cc694b0671db544e77c55c3736d13be850b8b4045145e982e072e6f938f'],
      'onnxruntime.dll': [17635328, '968d081836cad9af537105f59e34d4997bca2ce6d78ff39d3e47660620e8a642'],
      'sherpa-onnx-c-api.dll': [5963776, '8a64e1cca3b298a1f85ada767bcba532dc047d0a7c5823d124d34793f7fc815a'],
      'sherpa-onnx.node': [762368, '91927ecb1307382b37fb79ff234e4d4adfb87e88d57ac35b9e79497a13e3fb86'],
    },
  },
  'darwin-arm64': {
    bytes: 10822267, digest: 'a282cf279c5e437dc66646508952131da7f98c791bdd7c73f7031dcc406c1be0',
    files: {
      'libonnxruntime.dylib': [29006384, 'b0613d0ae53199a83b05fa48e169211498e9d40d54beaa372068ebe5ec5b0929'],
      'libsherpa-onnx-c-api.dylib': [7013208, 'c9b16ee13da670f606815a4df73dcbd6e1f1749799205093c4edbd5c61621157'],
      'sherpa-onnx.node': [947008, '6d5de61caae82dd0ac88d3de4d46cf8f3bdaf5a4f9c4648a3e75ab9c85c8d38a'],
    },
  },
  'darwin-x64': {
    bytes: 12045255, digest: '59357df99ecbb1ce6a665fd6e848ef8c73336e7c934e8b0078b64dbe2f5df05f',
    files: {
      'libonnxruntime.dylib': [32315856, '2bf27180c09e6fd3f407c9ab25205ebf1ff95f2d53bfa35e35409b5849e0ac70'],
      'libsherpa-onnx-c-api.dylib': [7562088, '8fe7e4637ea30a273fad79de640c4b926de511974876c593b3e5b214a5dc0ce3'],
      'sherpa-onnx.node': [699448, '15af2b23e63f575d70c75b75eeb89738697299856c76f727994f0ca32f0bbc8b'],
    },
  },
  'linux-x64': {
    bytes: 11957555, digest: '12ea991d3532b9f0780071e52d706ff744b3badacd54600652ea667e9a98c7ab',
    files: {
      'sherpa-onnx.node': [1024344, 'bd5612398515636779d83c6c3a79ea3f81bb0b461b11afdb1884a9b36bdd468b'],
      'libonnxruntime.so': [27026609, '4b3607aebd1784b26b6f9b20e4bd974c7ab8287043e4d095cb7d2cb40b5e566e'],
      'libsherpa-onnx-c-api.so': [8143624, 'a90f21e18a473b0d026f8ad4ec8b01f1c4b4e78bb7f6e72aecc34b23f80de448'],
    },
  },
  'linux-arm64': {
    bytes: 14753238, digest: 'ac29f524c3746ad7f3ec97c5a6ee90fdae5b4bcf74c08aae558f8f89f3d26a19',
    files: {
      'sherpa-onnx.node': [947336, '3853bcfed4b1da4dd4f901a3dc75b8d9531562398b932f7e63d70bf379e4256a'],
      'libonnxruntime.so': [34606912, 'cfc800d4438f15e8d9017521326776ca7117d8783cb847ccccc2fc61ac4d540f'],
      'libsherpa-onnx-c-api.so': [7431768, '4dfe6165e0eb1dfd5d42df2fe20ace890b6c695b194387a72fc7011bc03baf88'],
    },
  },
};

export function sources(platform = process.platform, arch = process.arch) {
  const target = (platform === 'win32' ? 'win' : platform) + '-' + arch;
  if (!Object.hasOwn(platforms, target)) return [];
  const pkg = 'sherpa-onnx-' + target;
  const [name] = archiveNames(platform, arch);
  return [{ ...platforms[target], name, folder: 'package',
    url: 'https://registry.npmjs.org/' + pkg + '/-/' + name }, weights];
}

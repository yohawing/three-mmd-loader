---
title: アニメーション、カメラ、ライト
description: 再生位置を管理し、VMDのカメラとライトを描画へ反映します。
---

再生・一時停止やシーク、ポーズの切り替え、VMDのカメラとライトの反映を組み込むには、アプリケーション側で再生時刻を管理します。`model.update(seconds)`にはモーション先頭からの絶対秒を渡し、既定のMMDフレームレートは30です。

一時停止中は同じ再生位置を保持し、再開時に停止時間が加算されないよう時計を管理してください。このページのコード例は、[最初のモデルを表示する](/getting-started/first-model)で作成した`scene`、`camera`、`light`、`renderer`、`loader`、`model`を使う前提です。

## モーションとポーズを切り替える

新しいVMDを読み込むには`loader.loadAnimation()`を使います。返されたアニメーションを`model.setAnimation(animation)`へ渡すと、現在のモーションが置き換わります。

先頭から再生したい場合は、アプリケーション側の時計も0へ戻してください。`setAnimation()`はモーションの追加合成ではありません。

VPDファイルを静止ポーズとして適用する例です。

```ts
const poseAnimation = await loader.loadPoseAnimation("/poses/stand.vpd");
model.setAnimation(poseAnimation);
model.update(0);
```

## カメラとライトを反映する

設定したアニメーションにカメラやライトのキーが含まれる場合は、モデル更新後のランタイムから状態を取得します。次のコードは、[最初のアニメーションを再生する](/getting-started/first-animation)のレンダーループを置き換える例です。

```ts
import {
  applyMmdCameraStateToThreeCamera,
  applyMmdLightStateToThreeDirectionalLight
} from "@yohawing/three-mmd-loader";

const orthographicCamera = new THREE.OrthographicCamera();
const cameraOptions = { aspect: camera.aspect, orthographicCamera };
scene.add(light.target);
const startedAt = performance.now();

renderer.setAnimationLoop(() => {
  model.update((performance.now() - startedAt) / 1000);
  cameraOptions.aspect = camera.aspect;
  const cameraState = model.runtime.cameraState();
  const activeCamera = cameraState
    ? applyMmdCameraStateToThreeCamera(camera, cameraState, cameraOptions)
    : camera;
  applyMmdLightStateToThreeDirectionalLight(light, model.runtime.lightState());
  renderer.render(scene, activeCamera);
});
```

VMDの平行投影を反映するには`orthographicCamera`を渡し、ヘルパーが返したカメラで描画してください。ライトの方向は`light.target`との関係で決まるため、`light.target`もシーンへ追加します。MMDとThree.jsの座標系変換はヘルパーが担当します。

## カメラ用VMDが別ファイルにある場合

カメラ用の別VMDを`model.setAnimation()`へ渡すと、再生中のモデルモーションが上書きされます。別ファイルのカメラ・ライトを評価するには、次の手順でサンプラーを使ってください。

1. カメラ用またはライト用のVMDを`loader.loadAnimation()`で読み込みます。
2. カメラには`loader.createCameraTrackSampler(animation)`、ライトには`loader.createLightTrackSampler(animation)`を呼びます。WASMとTypeScriptの実装はローダーが選びます。
3. 書き込み先として再利用する状態オブジェクトをループの外で用意します。
4. モデルを秒単位で更新した後、同じ再生位置をVMDのフレーム番号（既定は`seconds * 30`）へ換算し、`sampler.sampleInto(frame, target)`を呼びます。
5. 状態が返ったフレームだけ、前項のヘルパーでカメラやライトへ反映します。`undefined`が返ったフレームは適用をスキップします。
6. 再生を終えたら`sampler.dispose()`で解放します。

サンプラーの詳しい挙動は、[ThreeMmdLoader](/api/loader)を参照してください。

Worker使用中に指定時刻の適用完了を待つ場合は、`await model.updateAsync(seconds)`を使います。詳しくは[Worker API](/api/worker)を参照してください。

## 再生中の姿勢にレイヤーを重ねる

この機能には `evaluateClipFrameWithPoseLayer` と `evaluateRestPoseWithPoseLayer` を含む mmd-anim WASM が必要です。開発時はサブモジュールを更新し、`npm run build:mmd-anim`、`npm run build` の順に実行します。旧版では有効なレイヤーを評価するとエラーになります。

```ts
const layer = model.layers.add({
  from: 62, to: 64.5, fade: 0.3,
  bones: { "首": { rotate: [0, 0, -10] } },
  ik: { "左手首": { offset: [0.3, 0, 0], wrist: "keep" } }
});
model.update(63);
layer.weight = 0.5;
model.update(63); // 同じ時刻でも重みの変更が反映される
layer.remove();
```

時刻は秒で、開始を含み終了を含みません。`fade` は区間の両端で内側に向かって smoothstep でなじませる秒数です。省略時は 0、上限は区間の半分です。`weight` は 0〜1 で既定値は 1 です。名前は PMX のボーン名から登録時に解決します。移動 `translate` は親座標系、回転 `rotate` はボーン自身の XYZ 順の度数です。いずれも MMD 座標系を使います。

VMD またはレスト姿勢に登録順でボーン差分を加え、モーフを上書き・展開し、腕IK、付与と通常のIK、物理の順に評価します。同じ手の腕IKも登録順に解きます。`offset` はその時点の手首からの差分、代わりに指定できる `target` は絶対位置です。両方ともモデル空間で指定します。`hint` はひじの曲げ方向を決めるモデル空間の点で、省略時は元の曲げ方向を使います。`wrist` は既定の `"keep"` で腕IK直前の手首の向きを保ち、`"follow"` で腕に追従します。標準の左右の腕・ひじ以外を使う場合は `upperArm` と `elbow` に名前を指定します。手のひらを頬に向けるには別途手首の回転調整が必要です。

低レベルの `runtime.evaluate` と `runtime.tick` は 1 回限りの `poseLayer` を受け取ります。`model.update` と `updateAsync` でも使えますが、有効な登録レイヤーとは併用できません。未使用の配列には長さ 0 の同型配列を渡します。

| 配列 | 1 件の内容 |
| --- | --- |
| `boneIndices` (Uint32Array) | ボーン番号 |
| `boneValues` (Float32Array) | 移動 xyz、右から掛ける単位四元数 xyzw |
| `armIndices` (Uint32Array) | 上腕、ひじ、手首の番号、フラグ |
| `armValues` (Float32Array) | 目標 xyz、ヒント点 xyz（未使用時は 0）、重み |

フラグは差分目標が 1、ヒントありは 2、手首追従は 4 のビット和です。`ik: false` でも腕IKは動作します。

Worker では `createWorkerMmdRuntimeFactory({ wasmRuntime: true })` を指定し、結果を待つ場合は `await model.updateAsync(seconds)` を使います。このモードでは PMX を Worker に渡し、初期化失敗時の自動フォールバックを無効にします。通常の Worker、DefaultMmdRuntime、HostRig、パース済みトラックのみの再生経路はレイヤーに対応していません。

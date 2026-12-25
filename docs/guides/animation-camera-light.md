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

## Control Rigでポーズを試す

`model.controlRig`を使うと、再生中の姿勢にボーンの回転や腕IKの補正を加え、結果をその場で確認できます。元のVMDは変わりません。

この例では、ポーズレイヤーに対応したmmd-anim WASMで読み込んだモデルを使います。[ビルド手順と対応ランタイム](#ビルド手順と対応ランタイム)を確認してください。

左手首を現在の位置から0.5単位上げ、首を8度傾けます。

1. 対象時刻を`physics: false`で評価し、`getPose()`で補正前の手首やひじの位置を読み取ります。
2. `rotate()`や`setArmIK()`で補正を指定します。
3. 同じ時刻を再評価し、`getPose()`で実際に届いた位置と回転を確認します。

```ts
const rig = model.controlRig;
const time = 1.65;
model.update(time, { physics: false });
const [x, y, z] = rig.getPose("左手首").position;
const [ex, ey, ez] = rig.getPose("左ひじ").position;

rig.rotate("首", [0, 0, -8]);
rig.setArmIK("left", {
  target: [x, y + 0.5, z],
  pole: [ex, ey, ez],
  wrist: "keep"
});
model.update(time, { physics: false });
const result = rig.getPose("左手首"); // 実際に届いた位置と回転
```

### 座標と角度を指定する

- `getPose()`: 直近の評価結果を返します。モデルの配置や拡縮を除いたMMDモデル空間での値です。`position`は位置（xyz）です。`rotation`は四元数（xyzw）です。Workerでは`await model.updateAsync(time, { physics: false })`の後に呼びます。
- `rotate()`: ボーン自身のXYZ順の差分角度（度）を指定します。
- `setArmIK()`: 左右はモデル本人から見て指定します。第1引数には`"left"`か`"right"`を渡します。

`target`と省略可能な`pole`はモデル空間の絶対位置で、`pole`はひじを向けたい側の点です。

手首の向きは`wrist`で決めます。既定の`"keep"`でFK後の向きを保ちます。`"follow"`で前腕に追従します。

同じボーンの回転や同じ側の腕IKを再設定すると、前の値を置き換えます。Control Rigの補正は同種の時間指定レイヤーの後に適用され、時刻を変えても維持されます。

FK全体の後に腕IKを解きます。手首の向きも調整したい場合は`rotate("左手首", ...)`と`"keep"`を組み合わせます。

`rig.weight = 0`で補正を一時的に無効化し、`1`に戻すと再適用できます。`rig.clear()`はControl Rigの補正だけを消し、重みを`1`に戻します。いずれの変更後も再評価が必要です。

### 手首を角度で調整する

左手首を手のひら側に5度、小指側に3度曲げ、10度ひねる例です。前の例と同じ時刻で結果を確認します。

```ts
rig.adjustWrist("left", { bend: 5, tilt: -3, twist: 10 });
model.update(time, { physics: false });
```

手首の微調整は度単位で指定します。正の値を指定したときの向きは次のとおりです。

- `bend`は手のひら側への曲げ
- `tilt`は親指側への曲げ
- `twist`は指の方向を軸にしたひねり

`adjustWrist()`は3項目を置き換え、省略した値を`0`に戻します。通常は手首のFK補正を置き換えます。

`hand`と`adjustWrist()`はいずれも、左右それぞれの「手首」「人指１」「中指１」「小指１」の標準ボーンが必要です。

### 手のひらをボーンに向ける

`setArmIK()`の`hand`に手のひらと指先の方向を指定します。腕IKの後、物理の前に手首の向きを合わせます。

次の例では、左手のひらを頭に向け、指先を上に向けます。手首の目標座標はモデルと時刻に合わせて調整します。

```ts
rig.setArmIK("left", {
  target: [-1.55, 16.18, 1.43],
  pole: [-2, 13, 3],
  hand: { palmToward: { bone: "頭" }, fingersToward: "up" }
});
model.update(time, { physics: false });
```

手のひらと指先には、それぞれ次のいずれかを指定します。

| 向けたい方向 | 指定例 |
| --- | --- |
| モデルの上下 | `"up"`（+Y）、`"down"`（−Y） |
| モデルの左右 | `"left"`（+X）、`"right"`（−X） |
| モデルの前後 | `"forward"`（−Z）、`"back"`（+Z） |
| 任意の方向 | モデル空間のゼロでないベクトル。例は`[1, 1, 0]` |
| ボーンの方向 | `{ bone: "頭" }` |

モデル空間の軸は、モーションで体が振り向いても変わりません。
ボーンを指定すると、評価のたびに手首からそのボーンへ向かう方向を使います。
手首の目標位置は引き続き`target`に絶対位置で指定します。

指の向きを優先し、手のひらの向きは指に直交する面へ投影します。2方向が平行になる指定は避けます。動くボーンが手首と重なったフレームや2方向が平行になったフレームでは、通常の腕IKの手首姿勢を使います。

方向を指定した後に`adjustWrist()`を呼ぶと、その向きを基準に角度を調整できます。角度は`hand`内にも指定できます。

重み`1`では`hand`が最終的な向きを決めます。指の曲げ方は元の姿勢を維持します。形状による接触判定は行いません。

### JSONで編集結果を確認する

開発環境でビルド後、姿勢の設定を`pose.json`に保存します。

素材パスにはJSONファイルからの相対パスまたは絶対パスを指定します。`motion`を省くとレスト姿勢から始まります。次のJSONの数値は一例です。

```json
{
  "model": "./model.pmx",
  "motion": "./motion.vmd",
  "seconds": 1.65,
  "rotate": {
    "首": [0, 0, -8]
  },
  "arms": {
    "left": {
      "target": [1.2, 17.5, -0.8],
      "pole": [1.5, 14, -2],
      "hand": {
        "palmToward": { "bone": "頭" },
        "fingersToward": "up"
      }
    }
  },
  "weight": 1,
  "inspect": [
    "頭",
    "左腕",
    "左ひじ",
    "左手首",
    "左中指先"
  ]
}
```

設定ファイルと出力先ディレクトリを指定してプレビュースクリプトを実行します。

```sh
node scripts/pose-preview.mjs pose.json test-results/pose
```

次の流れで座標と画像を見ながら姿勢を調整します。

1. 初回は`rotate`と`arms`を省いて実行します。`pose-report.json`の`before`で頭や手の座標を確認します。
2. 確認した座標をもとに手首の目標とひじの向きを指定して再実行します。
3. レポートの`after`と、`pose.png`の2方向の画像を見て調整します。

`pose.png`は標準的なMMDの「頭」ボーンを中心にした上半身の静止画です。物理はオフで評価し、同じ出力先では前の結果を上書きします。

## 時間指定レイヤーを姿勢に重ねる

再生区間を指定してボーンや腕IKの補正を重ねる場合は、`model.layers.add()`でレイヤーを登録します。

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

`from`と`to`は秒単位で、開始時刻を含み終了時刻を含みません。`fade`は区間の両端から内側へsmoothstepでなじませる秒数で、省略時は`0`、上限は区間の半分です。

`weight`は0〜1の範囲で指定します。既定値は1です。

ボーン名は登録時にPMXのボーン名から解決します。

移動の`translate`は親座標系で指定します。回転の`rotate`はボーン自身のXYZ順の度数で指定します。いずれもMMD座標系を使います。

各フレームでは、VMDまたはレスト姿勢に登録順でボーン差分を加え、モーフを上書き・展開します。続いて腕IK、付与と通常のIK、物理の順に評価します。同じ手の腕IKも登録順に解きます。

`ik`では次の項目を指定します。

- `offset`と`target`: モデル空間で手首の目標位置をどちらか一方で指定します。`offset`はその時点の手首からの差分、`target`は絶対位置です。
- `hint`: ひじの曲げ方向を決めるモデル空間の点です。省略時は元の曲げ方向を使います。
- `wrist`: 既定の`"keep"`は補正直前の手首の向きを保ちます。`"follow"`は腕に追従します。
- `upperArm`と`elbow`: 標準の左右の腕・ひじ以外のボーンを使う場合にボーン名を指定します。

手のひらを特定の方向に向ける場合は、Control Rigの`hand`を使います。

## 低レベルAPIで1回限りのレイヤーを渡す

1回の評価にだけ補正を加えるには`poseLayer`を渡します。低レベルAPIでは`runtime.evaluate()`と`runtime.tick()`で使えます。`model.update()`と`model.updateAsync()`でも渡せますが、有効な登録レイヤーとは併用できません。

未使用の配列には長さ`0`の同型配列を渡します。

| 配列 | 1件の内容 |
| --- | --- |
| `boneIndices`（`Uint32Array`） | ボーン番号 |
| `boneValues`（`Float32Array`） | 移動xyz、右から掛ける単位四元数xyzw |
| `armIndices`（`Uint32Array`） | 上腕、ひじ、手首の番号、フラグ |
| `armValues`（`Float32Array`） | 目標xyz、ヒント点xyz（未使用時は`0`）、重み |

フラグは差分目標が1、ヒントありが2、手首追従が4のビット和です。`ik: false`を指定した場合も腕IKは動作します。

## ビルド手順と対応ランタイム

次の2つの関数を含むmmd-anim WASMが必要です。

- `evaluateClipFrameWithPoseLayer`
- `evaluateRestPoseWithPoseLayer`

開発時はサブモジュールを更新し、`npm run build:mmd-anim`、`npm run build`の順に実行します。旧版では有効なレイヤーを評価するとエラーになります。

Workerでポーズレイヤーを使う場合は`createWorkerMmdRuntimeFactory({ wasmRuntime: true })`を指定します。結果を待つ場合は`await model.updateAsync(seconds)`を呼びます。このモードではPMXをWorkerに渡し、初期化失敗時の自動フォールバックを無効にします。

通常のWorker、`DefaultMmdRuntime`、`HostRig`、パース済みトラックのみの再生経路はレイヤーに対応していません。

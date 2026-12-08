"""Package the cs2-win-prob binary CatBoost release for the static viewer."""

import json
from argparse import ArgumentParser
from hashlib import file_digest
from pathlib import Path
from tempfile import TemporaryDirectory

from catboost import CatBoostClassifier


def export(release: Path, output: Path) -> None:
    manifest = json.loads((release / "model-manifest.json").read_text())
    if manifest["name"] != "catboost-round-win" or manifest["target"] != "round_winner":
        raise ValueError("expected the CatBoost round-win release")
    for name in ("model.cbm", "features.json"):
        with (release / name).open("rb") as file:
            if file_digest(file, "sha256").hexdigest() != manifest["assets"][name]:
                raise ValueError(f"checksum mismatch for {name}")

    schema = json.loads((release / "features.json").read_text())
    model = CatBoostClassifier()
    model.load_model(release / "model.cbm")
    if (list(model.classes_) != ["T", "CT"] or model.feature_names_ != schema["input_columns"]
            or schema["numeric_missing_value"] != -1):
        raise ValueError("incompatible feature encoding or class order")
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / "model.json"
        model.save_model(str(path), format="json")
        src = json.loads(path.read_text())
    indices = {f["feature_index"]: f["flat_feature_index"]
               for f in src["features_info"]["float_features"]}
    trees = []
    for tree in src["oblivious_trees"]:
        splits = []
        for split in tree["splits"]:
            if split["split_type"] != "FloatFeature":
                raise ValueError("expected numerical splits on the one-hot inputs")
            splits.append([indices[split["float_feature_index"]], split["border"]])
        trees.append({"splits": splits, "leaves": tree["leaf_values"]})
    scale, (bias,) = src["scale_and_bias"]
    data = dict(tag=manifest["tag"], sha256=manifest["assets"]["model.cbm"],
                columns=schema["input_columns"], scale=scale, bias=bias, trees=trees)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False) + "\n")


if __name__ == "__main__":
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("release", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    export(args.release, args.output)

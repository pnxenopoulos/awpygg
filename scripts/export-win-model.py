"""Package the cs2-win-prob CatBoost round-win or round-end release for the static viewer."""

import json
from argparse import ArgumentParser
from hashlib import file_digest
from pathlib import Path
from tempfile import TemporaryDirectory

from catboost import CatBoostClassifier


def export(release: Path, output: Path) -> None:
    manifest = json.loads((release / "model-manifest.json").read_text())
    targets = {"catboost-round-win": "round_winner", "catboost-round-end": "round_end_reason"}
    if manifest["name"] not in targets or manifest["target"] != targets[manifest["name"]]:
        raise ValueError("expected a CatBoost round-win or round-end release")
    for name in ("model.cbm", "features.json"):
        with (release / name).open("rb") as file:
            if file_digest(file, "sha256").hexdigest() != manifest["assets"][name]:
                raise ValueError(f"checksum mismatch for {name}")

    schema = json.loads((release / "features.json").read_text())
    model = CatBoostClassifier()
    model.load_model(release / "model.cbm")
    if (list(model.classes_) != schema["classes"] or model.feature_names_ != schema["input_columns"]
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
    scale, biases = src["scale_and_bias"]
    binary = manifest["name"] == "catboost-round-win"
    if binary and schema["classes"] != ["T", "CT"]:
        raise ValueError("unexpected class order for the round-win model")
    bias = biases[0] if binary else biases
    data = dict(tag=manifest["tag"], sha256=manifest["assets"]["model.cbm"],
                columns=schema["input_columns"], scale=scale, bias=bias, trees=trees)
    if not binary:
        data["classes"] = schema["classes"]
    if "uncontested_defuse" in schema:
        data["uncontested_defuse"] = schema["uncontested_defuse"]
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False) + "\n")


if __name__ == "__main__":
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("release", type=Path)
    cli.add_argument("output", type=Path)
    args = cli.parse_args()
    export(args.release, args.output)

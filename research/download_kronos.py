from pathlib import Path
from huggingface_hub import snapshot_download
root=Path(__file__).resolve().parent / "models"
for model in ("Kronos-small","Kronos-Tokenizer-base"):
    snapshot_download(repo_id="NeoQuasar/"+model,local_dir=root/model,token=False)

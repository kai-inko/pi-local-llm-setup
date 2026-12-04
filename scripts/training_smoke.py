"""Synthetic local CPU test. No model, dataset or service downloads."""
from pathlib import Path
import tempfile

from datasets import Dataset
from tokenizers import Tokenizer
from tokenizers.models import WordLevel
from tokenizers.pre_tokenizers import Whitespace
import torch

torch.set_num_threads(1)
torch.manual_seed(5)
assert torch.ones(2, dtype=torch.float32, device='cpu').sum().item() == 2
examples = Dataset.from_dict({'text':['hello world','world hello']})
tok = Tokenizer(WordLevel({'[UNK]':0,'hello':1,'world':2}, unk_token='[UNK]'))
tok.pre_tokenizer = Whitespace()
x = torch.tensor([tok.encode(row['text']).ids for row in examples],dtype=torch.float32)
model = torch.nn.Linear(2,1)
opt = torch.optim.SGD(model.parameters(),lr=.01)
initial = model.weight.detach().clone()
opt.zero_grad()
model(x).square().mean().backward()
opt.step()
assert not torch.equal(initial,model.weight)
with tempfile.TemporaryDirectory() as directory:
    from safetensors.torch import load_file, save_file
    path = str(Path(directory)/'synthetic.safetensors')
    save_file(model.state_dict(),path)
    clone = torch.nn.Linear(2,1)
    clone.load_state_dict(load_file(path))
    torch.testing.assert_close(clone(x),model(x))
print('CPU FP32, dataset, tokenizer, synthetic optimizer and safetensors checkpoint passed')

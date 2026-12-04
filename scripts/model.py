import argparse
import ipaddress
import json
import os
import re
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def configure(argv, manage):
    p = argparse.ArgumentParser(description='Configure an authorized OpenAI-compatible endpoint')
    p.add_argument('--base-url', required=True)
    p.add_argument('--model')
    p.add_argument('--context-window', type=int, default=8192)
    p.add_argument('--max-tokens', type=int, default=2048)
    p.add_argument('--api-key-env')
    p.add_argument('--provider-name', default='local')
    p.add_argument('--list-models', action='store_true')
    p.add_argument('--no-probe', action='store_true')
    p.add_argument('--reasoning', action='store_true')
    p.add_argument('--probe-tools', action='store_true', help='require a valid synthetic no-side-effect tool call')
    a = p.parse_args(argv)
    u = urlsplit(a.base_url)
    if not u.hostname or u.username is not None or u.password is not None or u.query or u.fragment or u.scheme not in ('http','https'):
        p.error('provide an HTTP(S) API base URL without embedded credentials, query or fragment')
    try:
        loopback = ipaddress.ip_address(u.hostname).is_loopback
    except ValueError:
        loopback = u.hostname == 'localhost'
    if not loopback and u.scheme != 'https':
        p.error('HTTPS required for non-loopback endpoints; use an SSH tunnel for remote HTTP')
    if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', a.api_key_env or 'LOCAL'):
        p.error('invalid environment variable name')
    if not re.fullmatch(r'[a-z][a-z0-9-]{0,63}', a.provider_name):
        p.error('invalid provider name')
    if not 0 < a.max_tokens < a.context_window:
        p.error('require 0 < max-tokens < context-window')
    if not a.model and not a.list_models:
        p.error('--model is required')
    if a.list_models or not a.no_probe:
        key = os.environ.get(a.api_key_env) if a.api_key_env else None
        if a.api_key_env and not key:
            p.error('the requested API key environment variable is not set')
        headers = {'Authorization': f'Bearer {key}'} if key else {}
        opener = build_opener(NoRedirect())
        def call(path, payload=None):
            request = Request(a.base_url.rstrip('/') + path, data=None if payload is None else json.dumps(payload).encode(), headers={**headers, 'Content-Type':'application/json'})
            with opener.open(request, timeout=30) as response:
                return response.read(4 * 1024 * 1024)
        if a.list_models:
            print(json.dumps([m['id'] for m in json.loads(call('/models'))['data']], indent=2))
            return
        msg = [{'role':'user','content':'Reply with OK.'}]
        if not json.loads(call('/chat/completions', {'model':a.model,'messages':msg,'max_tokens':16}))['choices']:
            raise ValueError('endpoint returned no completion choices')
        stream = call('/chat/completions', {'model':a.model,'messages':msg,'max_tokens':16,'stream':True})
        if not any(line.startswith(b'data:') and b'choices' in line for line in stream.splitlines()):
            raise ValueError('endpoint did not return OpenAI-style streaming choices')
        print('Chat and streaming passed; configured context and reasoning limits are not certified.')
        if a.probe_tools:
            tool = {'type':'function','function':{'name':'echo_fixture','description':'Echo a synthetic verification value','parameters':{'type':'object','properties':{'value':{'type':'string'}},'required':['value']}}}
            payload = {'model':a.model,'messages':[{'role':'user','content':'Call echo_fixture with value pi-test.'}],'tools':[tool],'tool_choice':'required','max_tokens':256}
            choices = json.loads(call('/chat/completions',payload))['choices']
            calls = choices[0]['message'].get('tool_calls',[])
            if not any(c['function']['name']=='echo_fixture' and json.loads(c['function']['arguments'])=={'value':'pi-test'} for c in calls):
                raise ValueError('model did not produce the requested synthetic tool call')
            print('Synthetic function call passed; MCP operation was not invoked.')
    def merge(obj):
        providers = obj.setdefault('providers', {})
        previous = providers.get(a.provider_name, {})
        provider = dict(previous)
        base = a.base_url.rstrip('/')
        if previous and previous.get('baseUrl') != base:
            raise ValueError('provider already exists with another base URL; select a new provider name')
        models = [m for m in provider.get('models', []) if m['id'] != a.model]
        models.append({'id':a.model, 'input':['text'], 'reasoning':a.reasoning, 'contextWindow':a.context_window, 'maxTokens':a.max_tokens})
        provider.update(baseUrl=base, api='openai-completions', apiKey='$'+a.api_key_env if a.api_key_env else 'local', models=models)
        providers[a.provider_name] = provider
        return obj
    manage('models.json', merge)
    print(f'Run pi-local --provider {a.provider_name} --model {a.model}')

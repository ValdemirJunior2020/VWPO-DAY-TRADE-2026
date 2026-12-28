"""Credential-free fixtures; no network, model or external dependencies."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace, ModuleType
from unittest import TestCase, main
from unittest.mock import patch
import sys

spec = importlib.util.spec_from_file_location("research_worker", Path(__file__).resolve().parents[1]/"research"/"worker.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class ResearchWorkerTest(TestCase):
    def test_native_model_is_fixed_and_no_compat_endpoint(self):
        module=ModuleType("langchain_ollama")
        module.ChatOllama=lambda **kwargs: kwargs
        with patch.dict(sys.modules,{"langchain_ollama":module}):
            kwargs=worker.local_ollama_client("ollama","qwen3.5:9b",worker.LOCAL_OLLAMA).get_llm()
            self.assertEqual(kwargs["base_url"],"http://127.0.0.1:11434")
            self.assertEqual(kwargs["model"],"qwen3.5:9b")
            self.assertFalse(kwargs["reasoning"])
            self.assertEqual(kwargs["num_ctx"],8192)
            self.assertFalse(kwargs["client_kwargs"]["follow_redirects"])
            self.assertFalse(kwargs["client_kwargs"]["trust_env"])
            for provider, model, url in [("openai","qwen3.5:9b",worker.LOCAL_OLLAMA),("ollama","cloud-model",worker.LOCAL_OLLAMA),("ollama","qwen3.5:9b","https://example.org")]:
                with self.assertRaises(ValueError):
                    worker.local_ollama_client(provider,model,url)

    def test_no_paid_vendor_in_fallback_chain(self):
        a=lambda: None
        interface=SimpleNamespace(VENDOR_METHODS={"tool":{"yfinance":a,"alpha_vantage":lambda: None}})
        worker.free_yahoo_only(interface)
        self.assertEqual(interface.VENDOR_METHODS,{"tool":{"yfinance":a}})

    def test_error_export_does_not_reveal_credentials_or_request_body(self):
        error=RuntimeError("invalid tool schema; api_key=SECRET diagnostic URL https://secret.invalid")
        error.status_code=400
        diag=worker.safe_diagnostic(error,"native graph execution")
        self.assertEqual(diag["httpStatus"],400)
        self.assertEqual(diag["category"],"tool-call compatibility")
        self.assertNotIn("SECRET",str(diag))
        self.assertNotIn("secret.invalid",str(diag))

    def test_full_graph_called_with_native_factory_and_only_complete_if_all_reports(self):
        packages={n:ModuleType(n) for n in ("tradingagents","tradingagents.default_config","tradingagents.graph","tradingagents.graph.trading_graph","tradingagents.dataflows","tradingagents.dataflows.interface","langchain_ollama")}
        graph=packages["tradingagents.graph.trading_graph"]
        graph.create_llm_client=object()
        original=graph.create_llm_client
        packages["tradingagents.graph"].trading_graph=graph
        interface=packages["tradingagents.dataflows.interface"]
        packages["tradingagents.dataflows"].interface=interface
        interface.VENDOR_METHODS={"news":{"yfinance":object(),"alpha_vantage":object()}}
        packages["tradingagents.default_config"].DEFAULT_CONFIG={"data_vendors":{"news":"alpha_vantage"}}
        packages["langchain_ollama"].ChatOllama=object
        test=self
        class FakeGraph:
            def __init__(self,selected_analysts,debug,config):
                test.assertIs(graph.create_llm_client,worker.local_ollama_client)
                test.assertEqual(config["backend_url"],worker.LOCAL_OLLAMA)
                test.assertEqual(config["data_vendors"],{"news":"yfinance"})
                test.assertEqual(selected_analysts,["market","news","fundamentals"])
            def propagate(self,symbol,date):
                test.assertEqual(symbol,"BRK-B")
                return {"market_report":"market","news_report":"news","fundamentals_report":"fundamentals","investment_debate_state":{"bull_history":"bull","bear_history":"bear"},"risk_debate_state":{"history":"risk"},"final_trade_decision":"assessment"},"Hold"
        graph.TradingAgentsGraph=FakeGraph
        with patch.dict(sys.modules,packages):
            result=worker.tradingagents({"symbol":"BRK.B","date":"2026-12-24"})
            self.assertEqual(result["status"],"COMPLETE")
            self.assertEqual(result["adapter"],"native-ollama")
            self.assertIs(graph.create_llm_client,original)
            class PartialGraph(FakeGraph):
                def propagate(self,symbol,date):
                    return {}, "Hold"
            graph.TradingAgentsGraph=PartialGraph
            self.assertEqual(worker.tradingagents({"symbol":"BRK.B","date":"2026-12-24"})["status"],"PARTIAL")
            class FailedGraph(FakeGraph):
                def propagate(self,symbol,date):
                    raise RuntimeError("context length too long; SECRET")
            graph.TradingAgentsGraph=FailedGraph
            failure=worker.tradingagents({"symbol":"BRK.B","date":"2026-12-24"})
            self.assertEqual(failure["status"],"UNAVAILABLE")
            self.assertEqual(failure["diagnostic"]["category"],"context limit")
            self.assertNotIn("SECRET",str(failure))
            self.assertIs(graph.create_llm_client,original)

if __name__=="__main__":
    main()

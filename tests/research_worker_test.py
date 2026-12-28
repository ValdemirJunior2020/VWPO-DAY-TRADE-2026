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
        packages={n:ModuleType(n) for n in ("tradingagents","tradingagents.default_config","tradingagents.graph","tradingagents.graph.trading_graph","tradingagents.graph.setup","langchain_core","langchain_core.messages","tradingagents.dataflows","tradingagents.dataflows.interface","langchain_ollama")}
        graph=packages["tradingagents.graph.trading_graph"]
        graph.create_llm_client=object()
        original=graph.create_llm_client
        packages["tradingagents.graph"].trading_graph=graph
        setup=packages["tradingagents.graph.setup"]
        packages["tradingagents.graph"].setup=setup
        originals={role:object() for role in worker.ANALYSTS}
        for role,original_factory in originals.items():
            setattr(setup,"create_"+role+"_analyst",original_factory)
        packages["langchain_core.messages"].AIMessage=lambda content:SimpleNamespace(content=content,tool_calls=[])
        interface=packages["tradingagents.dataflows.interface"]
        packages["tradingagents.dataflows"].interface=interface
        interface.VENDOR_METHODS={"news":{"yfinance":object(),"alpha_vantage":object()}}
        requests=[]
        def route_to_vendor(method,*args):
            requests.append((method,args))
            return "Verified source report with dated data"
        interface.route_to_vendor=route_to_vendor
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
                state={"company_of_interest":symbol,"trade_date":date}
                model=SimpleNamespace(invoke=lambda prompt:SimpleNamespace(content="Dated analysis",tool_calls=[]))
                for role in worker.ANALYSTS:
                    result=getattr(setup,"create_"+role+"_analyst")(model)(state)
                    test.assertEqual(result["messages"][0].tool_calls,[])
                    state.update(result)
                return {**state,"investment_debate_state":{"bull_history":"bull","bear_history":"bear"},"risk_debate_state":{"history":"risk"},"final_trade_decision":"assessment"},"Hold"
        graph.TradingAgentsGraph=FakeGraph
        with patch.dict(sys.modules,packages):
            result=worker.tradingagents({"symbol":"BRK.B","date":"2026-12-24"})
            self.assertEqual(result["status"],"COMPLETE")
            self.assertEqual(result["adapter"],"native-ollama")
            self.assertEqual(result["adapterRevision"],worker.ADAPTER_REVISION)
            self.assertEqual(len(requests),7)
            self.assertEqual(set(result["analystCoverage"]),set(worker.ANALYSTS))
            for role in worker.ANALYSTS:
                self.assertIs(getattr(setup,"create_"+role+"_analyst"),originals[role])
            self.assertIs(graph.create_llm_client,original)
            interface.route_to_vendor=lambda *args:"No data found"
            self.assertEqual(worker.tradingagents({"symbol":"BRK.B","date":"2026-12-24"})["status"],"PARTIAL")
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

    def test_analyst_no_repeated_tool_loop_even_if_model_requests_tools(self):
        m=ModuleType("langchain_core.messages")
        m.AIMessage=lambda content:SimpleNamespace(content=content,tool_calls=[])
        calls=[]
        interface=SimpleNamespace(route_to_vendor=lambda *args:(calls.append(args) or "Dated evidence"))
        model=SimpleNamespace(invoke=lambda prompt:SimpleNamespace(content="Not a final report",tool_calls=[{"name":"get_news"}]))
        audit={}
        with patch.dict(sys.modules,{"langchain_core.messages":m}):
            r=worker.bounded_analyst_factory("news",interface,audit)(model)({"company_of_interest":"COST","trade_date":"2026-12-24"})
        self.assertEqual(len(calls),2)
        self.assertEqual(r["messages"][0].tool_calls,[])
        self.assertFalse(audit["news"]["modelReport"])
        self.assertIn("did not return a usable",r["news_report"])

    def test_source_unavailability_and_context_bounds(self):
        self.assertEqual(worker.collected_text("Error fetching global news: SECRET"),"")
        self.assertEqual(worker.collected_text("No news found for COST"),"")
        self.assertLess(len(worker.collected_text("A"*9000)),3500)
        req=worker.analyst_requests("market","COST","2026-12-24")
        self.assertEqual(req[0],("get_stock_data",("COST","2026-11-24","2026-12-25")))
        self.assertEqual(worker.safe_diagnostic(type("GraphRecursionError",(Exception,),{})("limit"),"execution")["category"],"graph step limit")

if __name__=="__main__":
    main()


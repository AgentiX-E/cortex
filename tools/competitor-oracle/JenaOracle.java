// The Jena half of the competitor acceptance run.
//
// Reads one job per stdin line: `<id>\t<format>\t<path>\t<base>` for a parse job,
// `<id>\tshacl\t<path>\t-` for a ShaclValidator job, or `<id>\tresults-<ext>\t<path>\t-` for a
// SPARQL query result document (`.srx`, `.srj`, `.csv`, `.tsv`). Writes one line per job:
// `<id>\t<ok|error>\t<detail>`. Kept as a batch (one JVM for hundreds of cases) because a
// fresh JVM per case costs about a second and turns a two-minute reading into an hour.
//
// A result document may be a SELECT result table or an ASK boolean; the boolean reader is tried
// only when the table reader refuses the bytes, because both are valid answers to "is this a
// well-formed result document" and the formats do not always declare which one they carry.
//
// Not part of the build: `tools/competitor-acceptance.py` compiles it with the JDK on PATH
// against a Jena distribution named by JENA_HOME (or a checkout in /tmp).
import java.io.BufferedReader;
import java.io.FileInputStream;
import java.io.FileReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;

import org.apache.jena.graph.Graph;
import org.apache.jena.graph.GraphMemFactory;
import org.apache.jena.query.ResultSet;
import org.apache.jena.riot.Lang;
import org.apache.jena.riot.RDFParser;
import org.apache.jena.riot.ResultSetMgr;
import org.apache.jena.riot.resultset.ResultSetLang;
import org.apache.jena.riot.system.ErrorHandlerFactory;
import org.apache.jena.shacl.ShaclValidator;
import org.apache.jena.shacl.Shapes;
import org.apache.jena.shacl.ValidationReport;
import org.apache.jena.sparql.util.Context;

public final class JenaOracle {
    private static Lang results_lang(String format) {
        switch (format) {
            case "results-srx": return ResultSetLang.RS_XML;
            case "results-srj": return ResultSetLang.RS_JSON;
            case "results-csv": return ResultSetLang.RS_CSV;
            case "results-tsv": return ResultSetLang.RS_TSV;
            default: throw new IllegalArgumentException("unknown result format " + format);
        }
    }

    private static String lang_name(String format) {
        switch (format) {
            case "turtle": return "TURTLE";
            case "ntriples": return "NTRIPLES";
            case "nquads": return "NQUADS";
            case "trig": return "TRIG";
            case "rdfxml": return "RDFXML";
            default: throw new IllegalArgumentException("unknown format " + format);
        }
    }

    public static void main(String[] args) throws Exception {
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = in.readLine()) != null) {
            if (line.isEmpty()) continue;
            String[] parts = line.split("\t", -1);
            String id = parts[0];
            String format = parts[1];
            String path = parts[2];
            String base = parts[3];
            try {
                if (format.startsWith("results-")) {
                    Lang lang = results_lang(format);
                    String verdict;
                    try {
                        ResultSet rows = ResultSetMgr.read(new FileInputStream(path), lang);
                        int count = 0;
                        while (rows.hasNext()) { rows.next(); count++; }
                        verdict = "rows " + count;
                    } catch (Throwable table) {
                        boolean value = ResultSetMgr.readBoolean(new FileInputStream(path), lang);
                        verdict = "ask " + value;
                    }
                    out.println(id + "\tok\t" + verdict);
                } else if (format.equals("shacl")) {
                    Graph graph = GraphMemFactory.createDefaultGraph();
                    RDFParser.create().source(base.equals("-") ? path : base).lang(Lang.TURTLE)
                        .errorHandler(ErrorHandlerFactory.errorHandlerStd).parse(graph);
                    Graph data = GraphMemFactory.createDefaultGraph();
                    RDFParser.create().source(path).lang(Lang.TURTLE)
                        .errorHandler(ErrorHandlerFactory.errorHandlerStd).parse(data);
                    Shapes shapes = Shapes.parse(graph);
                    ValidationReport report = ShaclValidator.get().validate(shapes, data);
                    out.println(id + "\t" + (report.conforms() ? "ok" : "conforms-false") + "\t"
                        + (report.conforms() ? "" : "conforms=false"));
                } else {
                    Lang lang = org.apache.jena.riot.RDFLanguages.nameToLang(lang_name(format));
                    Graph graph = GraphMemFactory.createDefaultGraph();
                    RDFParser.create().source(path).lang(lang).base(base)
                        .errorHandler(ErrorHandlerFactory.errorHandlerStd).parse(graph);
                    out.println(id + "\tok\t" + graph.size());
                }
            } catch (Throwable error) {
                String detail = String.valueOf(error.getMessage() == null ? error.toString() : error.getMessage());
                detail = detail.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ');
                if (detail.length() > 200) detail = detail.substring(0, 200);
                out.println(id + "\terror\t" + detail);
            }
        }
    }
}

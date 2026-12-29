// The Jena half of the competitor acceptance run.
//
// Reads one job per stdin line: `<id>\t<format>\t<path>\t<base>` for a parse job, or
// `<id>\tshacl\t<path>\t-` for a ShaclValidator job. Writes one line per job:
// `<id>\t<ok|error>\t<detail>`. Kept as a batch (one JVM for hundreds of cases) because a
// fresh JVM per case costs about a second and turns a two-minute reading into an hour.
//
// Not part of the build: `tools/competitor-acceptance.py` compiles it with the JDK on PATH
// against a Jena distribution named by JENA_HOME (or a checkout in /tmp).
import java.io.BufferedReader;
import java.io.FileReader;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;

import org.apache.jena.graph.Graph;
import org.apache.jena.graph.GraphMemFactory;
import org.apache.jena.riot.Lang;
import org.apache.jena.riot.RDFParser;
import org.apache.jena.riot.system.ErrorHandlerFactory;
import org.apache.jena.shacl.ShaclValidator;
import org.apache.jena.shacl.Shapes;
import org.apache.jena.shacl.ValidationReport;
import org.apache.jena.sparql.util.Context;

public final class JenaOracle {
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
                if (format.equals("shacl")) {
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

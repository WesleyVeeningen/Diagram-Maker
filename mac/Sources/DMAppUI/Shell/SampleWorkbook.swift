import DMSpec
import DMWorkbook

// The workbook a new window opens with while the shell runs on FakeSession: the orders data
// source of the shared corpus (fixtures/spec/valid/example-ex1.dmw) with a hierarchy, a
// calculated field, a parameter and three sheets. It goes away with #89, when a new document
// starts empty and the landing asks for a file.

enum SampleWorkbook {
    static let json = #"""
        {
          "dashboards": [],
          "dataSources": [
            {
              "connection": {
                "embedded": false,
                "fileName": "orders.csv",
                "format": "csv",
                "kind": "file"
              },
              "dataSourceFilters": [],
              "extractFilters": [],
              "fields": [
                {
                  "column": "category",
                  "dataType": "string",
                  "defaultAggregation": "countd",
                  "id": "category",
                  "kind": "discrete",
                  "name": "Category",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "sub_category",
                  "dataType": "string",
                  "defaultAggregation": "countd",
                  "id": "sub_category",
                  "kind": "discrete",
                  "name": "Sub-Category",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "customer_name",
                  "dataType": "string",
                  "defaultAggregation": "countd",
                  "id": "customer_name",
                  "kind": "discrete",
                  "name": "Customer Name",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "order_date",
                  "dataType": "date",
                  "defaultAggregation": "max",
                  "id": "order_date",
                  "kind": "discrete",
                  "name": "Order Date",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "ship_date",
                  "dataType": "date",
                  "defaultAggregation": "max",
                  "id": "ship_date",
                  "kind": "discrete",
                  "name": "Ship Date",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "segment",
                  "dataType": "string",
                  "defaultAggregation": "countd",
                  "id": "segment",
                  "kind": "discrete",
                  "name": "Segment",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "region",
                  "dataType": "string",
                  "defaultAggregation": "countd",
                  "id": "region",
                  "kind": "discrete",
                  "name": "Region",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "state",
                  "dataType": "string",
                  "defaultAggregation": "countd",
                  "geoRole": "state",
                  "id": "state",
                  "kind": "discrete",
                  "name": "State",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "city",
                  "dataType": "string",
                  "defaultAggregation": "countd",
                  "geoRole": "city",
                  "id": "city",
                  "kind": "discrete",
                  "name": "City",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "product",
                  "dataType": "string",
                  "defaultAggregation": "countd",
                  "id": "product",
                  "kind": "discrete",
                  "name": "Product",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "order_id",
                  "dataType": "string",
                  "defaultAggregation": "countd",
                  "id": "order_id",
                  "kind": "discrete",
                  "name": "Order ID",
                  "role": "dimension",
                  "source": "column"
                },
                {
                  "column": "sales",
                  "dataType": "float",
                  "defaultAggregation": "sum",
                  "id": "sales",
                  "kind": "continuous",
                  "name": "Sales",
                  "role": "measure",
                  "source": "column"
                },
                {
                  "column": "profit",
                  "dataType": "float",
                  "defaultAggregation": "sum",
                  "id": "profit",
                  "kind": "continuous",
                  "name": "Profit",
                  "role": "measure",
                  "source": "column"
                },
                {
                  "column": "quantity",
                  "dataType": "integer",
                  "defaultAggregation": "sum",
                  "id": "quantity",
                  "kind": "continuous",
                  "name": "Quantity",
                  "role": "measure",
                  "source": "column"
                },
                {
                  "column": "discount",
                  "dataType": "float",
                  "defaultAggregation": "avg",
                  "id": "discount",
                  "kind": "continuous",
                  "name": "Discount",
                  "role": "measure",
                  "source": "column"
                },
                {
                  "dataType": "float",
                  "defaultAggregation": "agg",
                  "formula": "SUM([Profit]) / SUM([Sales])",
                  "id": "profit_ratio",
                  "kind": "continuous",
                  "name": "Profit Ratio",
                  "role": "measure",
                  "source": "calc"
                }
              ],
              "hierarchies": [
                {
                  "id": "geo",
                  "levels": [
                    "region",
                    "state",
                    "city"
                  ],
                  "name": "Geography"
                }
              ],
              "id": "orders",
              "name": "Orders",
              "transforms": [],
              "weekStart": "sunday"
            }
          ],
          "order": [
            "sheet1",
            "sheet2",
            "sheet3"
          ],
          "parameters": [
            {
              "allowed": {
                "kind": "range",
                "max": 20,
                "min": 1,
                "step": 1
              },
              "dataType": "integer",
              "id": "top_n",
              "name": "Top N",
              "value": 10
            }
          ],
          "sheets": [
            {
              "analytics": [],
              "columns": [
                {
                  "aggregation": "sum",
                  "field": "sales",
                  "id": "p1"
                }
              ],
              "dataSourceId": "orders",
              "filters": [
                {
                  "condition": {
                    "exclude": true,
                    "kind": "list",
                    "values": []
                  },
                  "date": {
                    "mode": "part",
                    "part": "year"
                  },
                  "field": "order_date",
                  "id": "f1",
                  "stage": "dimension"
                },
                {
                  "condition": {
                    "exclude": true,
                    "kind": "list",
                    "values": []
                  },
                  "field": "region",
                  "id": "f2",
                  "stage": "dimension"
                }
              ],
              "id": "sheet1",
              "layers": [
                {
                  "encodings": {
                    "color": {
                      "field": "segment",
                      "id": "p3"
                    },
                    "detail": [],
                    "label": [],
                    "tooltip": [
                      {
                        "aggregation": "agg",
                        "field": "profit_ratio",
                        "id": "p4"
                      }
                    ]
                  },
                  "id": "l1",
                  "markType": "auto"
                }
              ],
              "measureValues": [],
              "name": "Sales by sub-category",
              "options": {
                "aggregateMeasures": true,
                "showEmptyColumns": false,
                "showEmptyRows": false,
                "stack": "auto"
              },
              "pages": [],
              "rows": [
                {
                  "field": "sub_category",
                  "id": "p2"
                }
              ],
              "totals": {
                "columnGrandTotals": false,
                "columnGrandTotalsAt": "bottom",
                "rowGrandTotals": false,
                "rowGrandTotalsAt": "right",
                "using": "automatic"
              }
            },
            {
              "analytics": [],
              "columns": [
                {
                  "aggregation": "sum",
                  "field": "profit",
                  "id": "p1"
                }
              ],
              "dataSourceId": "orders",
              "filters": [],
              "id": "sheet2",
              "layers": [
                {
                  "encodings": {
                    "detail": [],
                    "label": [],
                    "tooltip": []
                  },
                  "id": "l1",
                  "markType": "auto"
                }
              ],
              "measureValues": [],
              "name": "Profit by state",
              "options": {
                "aggregateMeasures": true,
                "showEmptyColumns": false,
                "showEmptyRows": false,
                "stack": "auto"
              },
              "pages": [],
              "rows": [
                {
                  "field": "region",
                  "id": "p2"
                },
                {
                  "field": "state",
                  "id": "p3"
                }
              ],
              "totals": {
                "columnGrandTotals": false,
                "columnGrandTotalsAt": "bottom",
                "rowGrandTotals": false,
                "rowGrandTotalsAt": "right",
                "using": "automatic"
              }
            },
            {
              "analytics": [],
              "columns": [
                {
                  "date": {
                    "level": "month",
                    "mode": "trunc"
                  },
                  "field": "order_date",
                  "id": "p1"
                }
              ],
              "dataSourceId": "orders",
              "filters": [],
              "id": "sheet3",
              "layers": [
                {
                  "encodings": {
                    "detail": [],
                    "label": [],
                    "tooltip": []
                  },
                  "id": "l1",
                  "markType": "auto"
                }
              ],
              "measureValues": [],
              "name": "Monthly trend",
              "options": {
                "aggregateMeasures": true,
                "showEmptyColumns": false,
                "showEmptyRows": false,
                "stack": "auto"
              },
              "pages": [],
              "rows": [
                {
                  "aggregation": "sum",
                  "field": "sales",
                  "id": "p2"
                }
              ],
              "totals": {
                "columnGrandTotals": false,
                "columnGrandTotalsAt": "bottom",
                "rowGrandTotals": false,
                "rowGrandTotalsAt": "right",
                "using": "automatic"
              }
            }
          ],
          "version": 1
        }
        """#

    /// The sample, decoded through the same strict reader as a file
    static var workbook: Workbook {
        guard let workbook = openWorkbook(json).workbook else {
            preconditionFailure("The sample workbook no longer matches the spec")
        }
        return workbook
    }
}
